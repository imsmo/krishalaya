// core/media/__tests__/follow2b-media-expiry.spec.ts · PC-56 FOLLOW-2b, item 5 — THE EXPIRY WE REPORT IS THE URL'S OWN.
// FOLLOW-1c capped every URL at the signing credentials' remaining life but the callers kept reporting the CONFIGURED TTL: with 1 h STS
// credentials near their end, `expiresInSec: 900` described a URL that died in 120 s. Pinned here, with an injected STS chain (no network):
//   • ObjectStore's *WithExpiry variants return the lifetime the URL carries (= its X-Amz-Expires), capped by the credentials;
//   • media-links (upload + download), trade-invoice and the listing gallery report THAT value — never more than the URL's real expiry;
//   • S3_PRESIGN_EXPIRY_SEC is refused above 3600 (was 7 days), and its default (900) and the boundary still validate.
import { randomBytes } from 'node:crypto';
import { s3CredentialSource } from '@krishalaya/storage';
import { ObjectStore } from '../s3-presign.service';
import { MediaService } from '../media-links.service';
import { TradeInvoiceService } from '../../../modules/payments/services/trade-invoice.service';
import { ListingGalleryReadModel } from '../../../modules/listings/read-models/listing-gallery.read-model';
import { EnvSchema } from '../../config/env.validation';
import type { AppConfig } from '../../config/app-config';
import type { ResilienceService } from '../../resilience/resilience.service';

const hex = (n: number) => randomBytes(n).toString('hex');
const media = { region: 'ap-south-1', bucket: 'kv-media-synthetic', endpoint: null, forcePathStyle: false, presignExpirySec: 900, staticCredentials: null, maxUploadBytes: 52428800 };
const cfg = (over: Partial<typeof media> = {}) => ({ isProd: true, media: { ...media, ...over } }) as unknown as AppConfig;
const resilience = { run: (_n: string, fn: () => unknown) => fn() } as unknown as ResilienceService;
const sts = (lifetimeSec: number) => ({ accessKeyId: `SYN${hex(8).toUpperCase()}`, secretAccessKey: hex(20), sessionToken: hex(48), expiration: new Date(Date.now() + lifetimeSec * 1000) });
const storeWith = (lifetimeSec: number, over: Partial<typeof media> = {}) =>
  new ObjectStore(cfg(over), resilience, s3CredentialSource({ production: true, provider: async () => sts(lifetimeSec), refreshBeforeSec: 1 }));
const urlExpiry = (url: string) => Number(new URL(url).searchParams.get('X-Amz-Expires'));
const metrics = { inc: () => undefined, observe: () => undefined, gauge: () => undefined } as never;

describe('FOLLOW-2b · ObjectStore reports the lifetime the URL carries', () => {
  it('capped by credentials: config 900, credentials with 120 s left → expiresSec ≤ 120 and equal to X-Amz-Expires (upload and download)', async () => {
    const store = storeWith(120);
    for (const r of [await store.presignUploadWithExpiry('t/x/image/a.jpg'), await store.presignDownloadWithExpiry('t/x/image/a.jpg')]) {
      expect(r.expiresSec).toBeLessThanOrEqual(120);
      expect(r.expiresSec).toBeGreaterThan(0);
      expect(urlExpiry(r.url)).toBe(r.expiresSec);
    }
  });

  it('uncapped: long-lived credentials → exactly what was requested (or configured)', async () => {
    const store = storeWith(3600);
    expect((await store.presignDownloadWithExpiry('k')).expiresSec).toBe(900);
    expect((await store.presignDownloadWithExpiry('k', 300)).expiresSec).toBe(300);
  });

  it('the string variants still return the same URL shape (existing callers untouched)', async () => {
    const store = storeWith(120);
    expect(urlExpiry(await store.presignDownload('k'))).toBeLessThanOrEqual(120);
  });
});

describe('FOLLOW-2b · every caller reports the URL\'s own expiry', () => {
  const uow = { run: async (_t: string, fn: (tx: unknown) => unknown) => fn({}) } as never;
  const repo = {
    insertPending: async () => undefined,
    getVisible: async () => ({ s3Key: 't/x/image/a.jpg', scanStatus: 'clean' }),
  } as never;

  it.each([30, 120, 899, 900, 3600])('media-links: credentials with %i s left → reported ≤ the URL\'s X-Amz-Expires (download and upload)', async (life) => {
    const store = storeWith(life);
    const svc = new MediaService(uow, metrics, cfg(), store, repo);
    const d = await svc.getDownloadUrl('t', { userId: 'u', canModerate: false }, 'm');
    expect(d.expiresInSec).toBe(urlExpiry(d.url));
    expect(d.expiresInSec).toBeLessThanOrEqual(Math.min(life, 900));
    const u = await svc.requestUpload('t', 'u', { kind: 'image', mimeType: 'image/jpeg', declaredBytes: 1000 });
    expect(u.expiresInSec).toBe(urlExpiry(u.uploadUrl));
    expect(u.expiresInSec).toBeLessThanOrEqual(Math.min(life, 900));
  });

  it('trade-invoice: the 300 s PDF link reports what the credentials allow (120), not 300', async () => {
    const invoices = { getByOrderVisible: async () => ({ invoiceNo: 'INV-1', pdfMediaId: 'm' }), getCleanPdfKey: async () => 't/x/document/i.pdf' } as never;
    const svc = new TradeInvoiceService(metrics, storeWith(120), null as never, invoices, null as never);
    const r = await svc.downloadUrlForOrder('t', { userId: 'u', canModerate: false }, 'o');
    expect(r.expiresInSec).toBe(urlExpiry(r.url));
    expect(r.expiresInSec).toBeLessThanOrEqual(120);
    const long = await new TradeInvoiceService(metrics, storeWith(3600), null as never, invoices, null as never).downloadUrlForOrder('t', { userId: 'u', canModerate: false }, 'o');
    expect(long.expiresInSec).toBe(300);
  });

  it('gallery: the SHORTEST lifetime in the batch is reported, and it is no more than any item\'s URL', async () => {
    const query = jest.fn()
      .mockResolvedValueOnce({ rows: [{ status: 'published', visibility: 'public', seller_user_id: 's', seller_suspended: false }] })
      .mockResolvedValueOnce({ rows: [{ media_id: 'm1', s3_key: 'a.jpg', sort_order: 0 }, { media_id: 'm2', s3_key: 'b.jpg', sort_order: 1 }] });
    const replica = { forTenant: () => ({ query }) } as never;
    const g = await new ListingGalleryReadModel(replica, storeWith(90)).forListing('t', 'l');
    expect(g.items).toHaveLength(2);
    for (const i of g.items) expect(g.expiresInSec).toBeLessThanOrEqual(urlExpiry(i.url));
    expect(g.expiresInSec).toBeLessThanOrEqual(90);
  });
});

describe('FOLLOW-2b · S3_PRESIGN_EXPIRY_SEC is at most one hour', () => {
  const v = (x?: string) => EnvSchema.shape.S3_PRESIGN_EXPIRY_SEC.safeParse(x);
  it('3601 and the old 7-day maximum are refused; 3600, 900 and the default validate', () => {
    expect(v('3601').success).toBe(false);
    expect(v('604800').success).toBe(false);
    expect(v('3600').success).toBe(true);
    expect(v('900').success).toBe(true);
    const d = v(undefined);
    expect(d.success && d.data).toBe(900);
  });
});
