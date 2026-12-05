// src/core/media/__tests__/follow2b-admin-media-expiry.spec.ts · PC-56 FOLLOW-2b, item 5 — admin-api reports the URL's OWN lifetime.
// AdminObjectStore clamped the request and capped it by the credentials, then DISCARDED the capped value: org-kyc reveal and the SaaS
// invoice PDF reported `store.expirySec` (the configured maximum). Now the store returns { url, expiresSec } and both report — and the
// invoice audit records — the value the URL carries. Injected STS chain, no network; keys generated at run time.
import { randomBytes } from 'crypto';
import { s3CredentialSource } from '@krishalaya/storage';
import { AdminConfig } from '../../config/admin-config';
import { AdminObjectStore } from '../admin-object-store';
import { InvoicePdfService } from '../../../modules/billing-ops/services/invoice-pdf.service';
import { OrgKycOpsService } from '../../../modules/org-kyc-ops/services/org-kyc-ops.service';

const hex = (n: number) => randomBytes(n).toString('hex');
const fresh = () => randomBytes(32).toString('hex');
const prodBase = () => ({
  NODE_ENV: 'production', ADMIN_IP_ALLOWLIST: '203.0.113.7', ADMIN_REQUIRE_HARDWARE_KEY: 'true', ADMIN_OPERATOR_REGISTRY_ENABLED: 'true',
  ADMIN_JWT_SECRET: fresh(), DATABASE_ADMIN_URL: `postgresql://kv_admin:${fresh()}@db.example.com:5432/krishalaya`,
  ADMIN_OIDC_CLIENT_ID: 'client.apps.googleusercontent.com', ADMIN_OIDC_CLIENT_SECRET: fresh(),
  ADMIN_OIDC_REDIRECT_URI: 'https://admin-api.example.com/v1/auth/sso/callback', ADMIN_OIDC_ALLOWED_DOMAINS: 'example.com',
  ADMIN_CONSOLE_URL: 'https://admin.example.com', ADMIN_WEBAUTHN_RP_ID: 'example.com', ADMIN_WEBAUTHN_ORIGIN: 'https://admin.example.com',
  ADMIN_OPERATOR_BINDINGS: JSON.stringify([{ email: 'founder@example.com', roles: ['super_admin'] }]),
  MEDIA_BUCKET: 'kv-media-synthetic',
});
const sts = (lifetimeSec: number) => ({ accessKeyId: `SYN${hex(8).toUpperCase()}`, secretAccessKey: hex(20), sessionToken: hex(48), expiration: new Date(Date.now() + lifetimeSec * 1000) });
const storeWith = (life: number, max = '120') =>
  new AdminObjectStore(new AdminConfig({ ...prodBase(), MEDIA_PRESIGN_EXPIRY_SEC: max }), s3CredentialSource({ production: true, provider: async () => sts(life), refreshBeforeSec: 1 }));
const urlExpiry = (url: string) => Number(new URL(url).searchParams.get('X-Amz-Expires'));
const actor = { userId: '11111111-1111-4111-8111-111111111111', roles: ['super_admin'], ip: '10.0.0.1', requestId: 'r' } as any;

describe('FOLLOW-2b · AdminObjectStore.presignDownloadWithExpiry', () => {
  it('clamped to the configured maximum, capped by the credentials, and equal to the URL\'s X-Amz-Expires', async () => {
    const capped = await storeWith(60, '900').presignDownloadWithExpiry('k');
    expect(capped.expiresSec).toBeLessThanOrEqual(60);
    expect(urlExpiry(capped.url)).toBe(capped.expiresSec);
    const clamped = await storeWith(3600, '120').presignDownloadWithExpiry('k', 5000);
    expect(clamped.expiresSec).toBe(120);
    expect(urlExpiry(clamped.url)).toBe(120);
    const shorter = await storeWith(3600, '120').presignDownloadWithExpiry('k', 30);
    expect([shorter.expiresSec, urlExpiry(shorter.url)]).toEqual([30, 30]);
  });
});

describe('FOLLOW-2b · the callers report it', () => {
  it.each([45, 120, 3600])('SaaS invoice PDF: credentials with %i s left → reported (and audited) = the URL\'s expiry, never the configured maximum', async (life) => {
    const audits: any[] = [];
    const audit = { log: async (e: unknown) => { audits.push(e); } } as any;
    const repo = { getInvoice: async () => ({ id: 'i' }), invoicePdfAsset: async () => ({ s3Key: 'k.pdf', mediaId: 'm', invoiceNo: 'KV/26/1', mimeType: 'application/pdf', bytes: 10 }) } as any;
    const r = await new InvoicePdfService(audit, storeWith(life, '900'), repo).downloadUrl(actor, 'i');
    expect(r.expiresInSec).toBe(urlExpiry(r.url));
    expect(r.expiresInSec).toBeLessThanOrEqual(Math.min(life, 900));
    expect(audits[0].newValue.expiresInSec).toBe(r.expiresInSec);
  });

  it('org-kyc reveal: credentials with 50 s left → expiresInSec ≤ 50 and equal to the URL\'s', async () => {
    // the real service, its state checks satisfied by a minimal locked row; only the reveal path's store call matters here
    const store = storeWith(50, '120');
    const client = { query: jest.fn(async () => ({ rows: [], rowCount: 1 })) };
    const pool = { withTx: async (fn: (c: unknown) => unknown) => fn(client) } as any;
    const auditor = { write: jest.fn(async () => undefined) } as any;
    const repo = { scanKey: async () => 'org/k.pdf', insertDecision: async () => undefined } as any;
    const svc = new OrgKycOpsService(pool, auditor, repo, store);
    (svc as any).locked = async () => ({ tenantId: 't', status: 'pending', docTypeCode: 'pan_org' });
    (svc as any).refuse = () => undefined;
    const r = await svc.reveal(actor, 'd', 'Opening the scan to check the society registration number');
    expect(r.expiresInSec).toBe(urlExpiry(r.url));
    expect(r.expiresInSec).toBeLessThanOrEqual(50);
  });
});
