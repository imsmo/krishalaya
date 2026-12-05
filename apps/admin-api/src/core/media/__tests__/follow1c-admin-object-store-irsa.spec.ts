// src/core/media/__tests__/follow1c-admin-object-store-irsa.spec.ts · PC-56 FOLLOW-1c (D-4).
// admin-api signs its read-only download links with the same credential source as the api: IRSA in production (the
// config refuses static keys and a custom endpoint, mirroring apps/api), the static pair in dev/test. No network: the
// chain is injected. Every key, secret and token is generated at run time (public repository).
import { randomBytes } from 'crypto';
import { s3CredentialSource } from '@krishalaya/storage';
import { AdminConfig } from '../../config/admin-config';
import { AdminObjectStore } from '../admin-object-store';
import { MediaCredentialsUnavailableError, MediaNotConfiguredError } from '../media.errors';

const hex = (n: number) => randomBytes(n).toString('hex');
const fresh = () => randomBytes(32).toString('hex');
const errorOf = (fn: () => unknown): string => { try { fn(); return ''; } catch (e) { return (e as Error).message; } };
const prodBase = () => ({
  NODE_ENV: 'production', ADMIN_IP_ALLOWLIST: '203.0.113.7', ADMIN_REQUIRE_HARDWARE_KEY: 'true', ADMIN_OPERATOR_REGISTRY_ENABLED: 'true',
  ADMIN_JWT_SECRET: fresh(), DATABASE_ADMIN_URL: `postgresql://kv_admin:${fresh()}@db.example.com:5432/krishalaya`,
  ADMIN_OIDC_CLIENT_ID: 'client.apps.googleusercontent.com', ADMIN_OIDC_CLIENT_SECRET: fresh(),
  ADMIN_OIDC_REDIRECT_URI: 'https://admin-api.example.com/v1/auth/sso/callback', ADMIN_OIDC_ALLOWED_DOMAINS: 'example.com',
  ADMIN_CONSOLE_URL: 'https://admin.example.com', ADMIN_WEBAUTHN_RP_ID: 'example.com', ADMIN_WEBAUTHN_ORIGIN: 'https://admin.example.com',
  ADMIN_OPERATOR_BINDINGS: JSON.stringify([{ email: 'founder@example.com', roles: ['super_admin'] }]),
  MEDIA_BUCKET: 'kv-media-synthetic',
});
const sts = (lifetimeSec = 3600) => ({ accessKeyId: `SYN${hex(8).toUpperCase()}`, secretAccessKey: hex(20), sessionToken: hex(48), expiration: new Date(Date.now() + lifetimeSec * 1000) });

describe('admin-api config · production refuses static S3 keys (FOLLOW-1c D-4)', () => {
  it('a production config with only a bucket boots (IRSA signs)', () => {
    expect(() => new AdminConfig(prodBase())).not.toThrow();
  });
  it('MEDIA_ACCESS_KEY_ID or MEDIA_SECRET_ACCESS_KEY in production is refused, by name', () => {
    expect(errorOf(() => new AdminConfig({ ...prodBase(), MEDIA_ACCESS_KEY_ID: `SYN${hex(8)}`, MEDIA_SECRET_ACCESS_KEY: hex(20) })))
      .toMatch(/MEDIA_ACCESS_KEY_ID \/ MEDIA_SECRET_ACCESS_KEY must be EMPTY in production/);
    expect(errorOf(() => new AdminConfig({ ...prodBase(), MEDIA_ACCESS_KEY_ID: `SYN${hex(8)}` }))).toMatch(/must be EMPTY in production/);
    expect(errorOf(() => new AdminConfig({ ...prodBase(), MEDIA_SECRET_ACCESS_KEY: hex(20) }))).toMatch(/must be EMPTY in production/);
  });
  it('MEDIA_ENDPOINT in production is refused', () => {
    expect(errorOf(() => new AdminConfig({ ...prodBase(), MEDIA_ENDPOINT: 'http://127.0.0.1:9000' }))).toMatch(/MEDIA_ENDPOINT must be empty in production/);
  });
  it('outside production the static pair is still accepted (dev, MinIO, the 127.0.0.1 stub)', () => {
    expect(() => new AdminConfig({ NODE_ENV: 'test', MEDIA_BUCKET: 'b', MEDIA_ACCESS_KEY_ID: `SYN${hex(8)}`, MEDIA_SECRET_ACCESS_KEY: hex(20) })).not.toThrow();
  });
});

describe('AdminObjectStore on IRSA (FOLLOW-1c D-4)', () => {
  it('production: configured with a bucket and no key; the link carries the session token', async () => {
    const c = sts();
    const store = new AdminObjectStore(new AdminConfig(prodBase()), s3CredentialSource({ production: true, provider: async () => c }));
    expect(store.configured).toBe(true);
    const q = new URL(await store.presignDownload('t/x/kyc/a.pdf')).searchParams;
    expect(q.get('X-Amz-Security-Token')).toBe(c.sessionToken);
    expect(q.get('X-Amz-Credential')?.startsWith(`${c.accessKeyId}/`)).toBe(true);
    expect(q.get('X-Amz-Expires')).toBe('120');
  });

  it('the link never outlives the credentials', async () => {
    const store = new AdminObjectStore(new AdminConfig({ ...prodBase(), MEDIA_PRESIGN_EXPIRY_SEC: '900' }),
      s3CredentialSource({ production: true, provider: async () => sts(100), refreshBeforeSec: 30 }));
    expect(Number(new URL(await store.presignDownload('k')).searchParams.get('X-Amz-Expires'))).toBeLessThanOrEqual(100);
  });

  it('BOOT: production with a bucket refuses an empty chain by name; a working chain boots', async () => {
    const empty = new AdminObjectStore(new AdminConfig(prodBase()), s3CredentialSource({ production: true, provider: async () => ({}) }));
    await expect(empty.onModuleInit()).rejects.toThrow(/^FATAL: S3_CREDENTIALS_UNAVAILABLE/);
    const ok = new AdminObjectStore(new AdminConfig(prodBase()), s3CredentialSource({ production: true, provider: async () => sts() }));
    await expect(ok.onModuleInit()).resolves.toBeUndefined();
  });

  it('BOOT: no bucket ⇒ nothing to check (downloads say "not available"); outside production no chain call', async () => {
    const provider = jest.fn(async () => ({}));
    const noBucket: Record<string, string> = prodBase(); delete noBucket.MEDIA_BUCKET;
    await expect(new AdminObjectStore(new AdminConfig(noBucket), s3CredentialSource({ production: true, provider })).onModuleInit()).resolves.toBeUndefined();
    await expect(new AdminObjectStore(new AdminConfig({ NODE_ENV: 'test', MEDIA_BUCKET: 'b' }), s3CredentialSource({ provider })).onModuleInit()).resolves.toBeUndefined();
    expect(provider).not.toHaveBeenCalled();
  });

  it('a chain that fails at request time is a 503 S3_CREDENTIALS_UNAVAILABLE, not a URL signed with an empty key', async () => {
    const store = new AdminObjectStore(new AdminConfig(prodBase()), s3CredentialSource({ production: true, provider: async () => { throw new Error('sts down'); } }));
    await expect(store.presignDownload('k')).rejects.toBeInstanceOf(MediaCredentialsUnavailableError);
  });

  it('dev/test: no key ⇒ not configured (no AWS-chain hunt on a laptop); the static pair ⇒ configured, no token', async () => {
    const none = new AdminObjectStore(new AdminConfig({ NODE_ENV: 'test', MEDIA_BUCKET: 'b' }));
    expect(none.configured).toBe(false);
    await expect(none.presignDownload('k')).rejects.toBeInstanceOf(MediaNotConfiguredError);
    const keyId = `SYN${hex(8).toUpperCase()}`;
    const withPair = new AdminObjectStore(new AdminConfig({ NODE_ENV: 'test', MEDIA_BUCKET: 'b', MEDIA_ACCESS_KEY_ID: keyId, MEDIA_SECRET_ACCESS_KEY: hex(20) }));
    expect(withPair.configured).toBe(true);
    const q = new URL(await withPair.presignDownload('k')).searchParams;
    expect(q.get('X-Amz-Credential')?.startsWith(`${keyId}/`)).toBe(true);
    expect(q.has('X-Amz-Security-Token')).toBe(false);
  });
});
