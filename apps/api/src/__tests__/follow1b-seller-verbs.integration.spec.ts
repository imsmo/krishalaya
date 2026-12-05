// apps/api/src/__tests__/follow1b-seller-verbs.integration.spec.ts · PC-56 FOLLOW-1b · THE SELLER VERBS — real AppModule over HTTP,
// real Postgres with 0258, every tenant-realm write as kv_app under RLS.
//
// FOUNDER D-1 (Q-T1): a seller never releases a platform hold and never takes a lot out of a live auction.
// FOUNDER D-2 (Law 3): repost is idempotency-keyed like extend / archive.
//
//   I3  an owner's PUBLISH or REPOST of a HELD listing → 409 LISTING_HELD_BY_PLATFORM, status stays `held` (a tenant moderator too —
//       the desk is admin-api's); the same for a lot UNDER AUCTION → 409 LISTING_IN_AUCTION, status stays `reserved_auction`;
//       a direct UPDATE by kv_app without the path named → 23514; the moderation release (the path named) and the AUCTION CANCEL
//       still pass. (The admin-api desk's own release is proven live in apps/admin-api … follow1b-desk-release.integration.spec.ts.)
//   I4  two reposts with the same Idempotency-Key → ONE transition, the SAME body, ONE audit row; no key → 400 by name, nothing moved.
//
// Fixtures invent nobody: users are random ids with the fixture's placeholder name; places are none.
import 'reflect-metadata';
import request from 'supertest';
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Pool } from 'pg';
import { bootstrapE2EApp, mintToken, authHeaders } from '../../test/e2e/bootstrap';
import { makeTenant, makeUser } from '../../test/helpers/fixtures';
import { AuctionHarness, buildHarness, makeListing } from '../modules/auctions/__tests__/auction-harness';

const APP_URL = process.env.DATABASE_URL;
const ADMIN_URL = process.env.DATABASE_ADMIN_URL;
const run = APP_URL && ADMIN_URL ? describe : describe.skip;

run('PC-56 FOLLOW-1b · the seller verbs — no seller release of a platform hold or a live auction; repost is idempotent (integration, HTTP + 0258)', () => {
  let app: INestApplication; let http: any; let admin: Pool; let kvApp: Pool; let h: AuctionHarness;   // eslint-disable-line @typescript-eslint/no-explicit-any
  const T = randomUUID();
  let seller = ''; let staff = '';
  let ownerAuth: Record<string, string> = {}; let staffAuth: Record<string, string> = {};
  let product = ''; let category = '';
  const key = () => `f1b-${randomUUID()}`;

  async function listing(status: string, extra: { expiresAt?: string } = {}): Promise<string> {
    return (await admin.query(
      `INSERT INTO listings (tenant_id, seller_user_id, product_id, category_id, title, quantity_total, quantity_available, min_order_qty, unit_code,
                             price_minor, currency_code, status, visibility, expires_at)
       VALUES ($1, $2, $3, $4, 'Follow-1b lot', 10, 10, 1, 'quintal', 600000, 'INR', $5::listing_status, 'public', $6::timestamptz) RETURNING id`,
      [T, seller, product, category, status, extra.expiresAt ?? null])).rows[0].id;
  }
  const row = async (id: string) => (await admin.query(`SELECT status::text s, version, price_minor::text p FROM listings WHERE id = $1`, [id])).rows[0];
  /** A write as the request tier's role (kv_app) under this tenant's RLS context, optionally naming a release path. */
  async function asKvApp(id: string, via: string | null): Promise<string> {
    const c = await kvApp.connect();
    try {
      await c.query('BEGIN');
      await c.query(`SELECT set_config('app.tenant_id', $1, true)`, [T]);
      if (via) await c.query(`SELECT set_config('krishalaya.listing_release', $1, true)`, [via]);
      const r = await c.query(`UPDATE listings SET status = 'published' WHERE id = $1 RETURNING status::text s`, [id]);
      await c.query('COMMIT');
      return r.rows[0]?.s ?? 'no-row';
    } catch (e) {
      await c.query('ROLLBACK').catch(() => undefined);
      throw e;
    } finally { c.release(); }
  }

  beforeAll(async () => {
    process.env.JOBS_ENABLED = 'false'; process.env.RELAY_ENABLED = 'false';
    (BigInt.prototype as unknown as { toJSON: () => string }).toJSON = function () { return this.toString(); };
    admin = new Pool({ connectionString: ADMIN_URL });
    kvApp = new Pool({ connectionString: APP_URL });
    await makeTenant(admin, T, `Follow1b Org ${T.slice(0, 6)}`);
    seller = await makeUser(admin); staff = await makeUser(admin);
    for (const [u, code] of [[seller, 'farmer'], [staff, 'tenant_admin']] as const) {
      await admin.query(`INSERT INTO user_tenant_roles (user_id, tenant_id, role_id, is_active) SELECT $1, $2, id, true FROM roles WHERE code = $3 ON CONFLICT DO NOTHING`, [u, T, code]);
    }
    await admin.query(`INSERT INTO units (code, default_name, unit_class, is_active) VALUES ('quintal', 'Quintal', 'mass', true) ON CONFLICT (code) DO NOTHING`);
    const code = 'c1b' + randomUUID().replace(/-/g, '').slice(0, 12);
    category = (await admin.query(`INSERT INTO categories (code, default_name, path, depth, is_active) VALUES ($1::text, 'Follow-1b Category', $1::text::ltree, 1, true) RETURNING id`, [code])).rows[0].id;
    product = (await admin.query(`INSERT INTO products (category_id, default_name, default_unit, is_active) VALUES ($1, 'Follow-1b Groundnut', 'quintal', true) RETURNING id`, [category])).rows[0].id;
    app = await bootstrapE2EApp(); http = app.getHttpServer();
    ownerAuth = authHeaders(mintToken(app, { userId: seller, tenantId: T, roles: ['farmer'], perms: ['listing.create', 'listing.update', 'listing.publish'] }), T);
    staffAuth = authHeaders(mintToken(app, { userId: staff, tenantId: T, roles: ['tenant_admin'], perms: ['listing.update', 'listing.publish', 'listing.moderate'] }), T);
    h = buildHarness(APP_URL!);
  }, 240_000);

  afterAll(async () => {
    await admin?.query(`UPDATE outbox_events SET status='published', published_at=now() WHERE status='pending' AND tenant_id = $1`, [T]).catch(() => undefined);
    await Promise.race([app?.close().catch(() => undefined), new Promise((r) => setTimeout(r, 15_000))]);
    await h?.close(); await kvApp?.end(); await admin?.end();
  }, 40_000);

  // ---------------------------------------------------------------- I3 ----------------------------------------------------------------
  describe('I3 · a platform hold', () => {
    let held = '';
    beforeAll(async () => { held = await listing('held'); });

    it('the owner\'s PUBLISH → 409 LISTING_HELD_BY_PLATFORM; status stays held', async () => {
      const r = await request(http).post(`/v1/listings/${held}/publish`).set(ownerAuth);
      expect([r.status, r.body?.error?.code]).toEqual([409, 'LISTING_HELD_BY_PLATFORM']);
      expect((await row(held)).s).toBe('held');
    });

    it('the owner\'s REPOST (keyed) → 409 LISTING_HELD_BY_PLATFORM; status and price unchanged', async () => {
      const r = await request(http).post(`/v1/listings/${held}/repost`).set({ ...ownerAuth, 'Idempotency-Key': key() }).send({ durationDays: 7, newPriceMinor: '650000' });
      expect([r.status, r.body?.error?.code]).toEqual([409, 'LISTING_HELD_BY_PLATFORM']);
      expect(await row(held)).toMatchObject({ s: 'held', p: '600000' });
    });

    it('a TENANT moderator (listing.moderate) is refused too — the hold is the platform desk\'s, not the organisation\'s', async () => {
      const a = await request(http).post(`/v1/listings/${held}/publish`).set(staffAuth);
      const b = await request(http).post(`/v1/listings/${held}/repost`).set({ ...staffAuth, 'Idempotency-Key': key() }).send({});
      expect([a.status, a.body?.error?.code, b.status, b.body?.error?.code]).toEqual([409, 'LISTING_HELD_BY_PLATFORM', 409, 'LISTING_HELD_BY_PLATFORM']);
      expect((await row(held)).s).toBe('held');
    });

    it('a direct UPDATE by kv_app that names no path → 23514; naming the auction path is not enough either', async () => {
      await expect(asKvApp(held, null)).rejects.toMatchObject({ code: '23514', message: expect.stringContaining('LISTING_HELD_BY_PLATFORM') });
      await expect(asKvApp(held, 'auction')).rejects.toMatchObject({ code: '23514' });
      expect((await row(held)).s).toBe('held');
    });

    it('the MODERATION release (the path named) still passes', async () => {
      expect(await asKvApp(held, 'moderation')).toBe('published');
    });
  });

  describe('I3 · a lot under auction', () => {
    let lot = ''; let auctionId = '';
    beforeAll(async () => {
      lot = await makeListing(admin, T, seller, `Follow-1b auction lot ${randomUUID().slice(0, 4)}`, 200, 'kg');
      const iso = (ms: number) => new Date(Date.now() + ms).toISOString();
      const c = await h.auctions.create(T, { userId: seller }, key(), { listingId: lot, kind: 'english_open', startPriceMinor: '61000', minIncrementMinor: '500',
        startsAt: iso(-1000), endsAt: iso(3_600_000) });
      auctionId = c.auctionId;
      expect(await h.auctions.open(T, auctionId)).toBe(true);
      expect((await row(lot)).s).toBe('reserved_auction');
    }, 60_000);

    it('the owner\'s PUBLISH → 409 LISTING_IN_AUCTION; status stays reserved_auction', async () => {
      const r = await request(http).post(`/v1/listings/${lot}/publish`).set(ownerAuth);
      expect([r.status, r.body?.error?.code]).toEqual([409, 'LISTING_IN_AUCTION']);
      expect((await row(lot)).s).toBe('reserved_auction');
    });

    it('the owner\'s REPOST (keyed) → 409 LISTING_IN_AUCTION; status stays reserved_auction', async () => {
      const r = await request(http).post(`/v1/listings/${lot}/repost`).set({ ...ownerAuth, 'Idempotency-Key': key() }).send({ durationDays: 7 });
      expect([r.status, r.body?.error?.code]).toEqual([409, 'LISTING_IN_AUCTION']);
      expect((await row(lot)).s).toBe('reserved_auction');
    });

    it('a direct UPDATE by kv_app that names no path → 23514; naming the moderation path is not enough either', async () => {
      await expect(asKvApp(lot, null)).rejects.toMatchObject({ code: '23514', message: expect.stringContaining('LISTING_IN_AUCTION') });
      await expect(asKvApp(lot, 'moderation')).rejects.toMatchObject({ code: '23514' });
      expect((await row(lot)).s).toBe('reserved_auction');
    });

    it('the AUCTION CANCEL (tenant admin, reason recorded) still releases the lot to published', async () => {
      const out = await h.auctions.cancel(T, { userId: staff, onBehalf: true, cancelLive: true, pauseEntry: true } as never, auctionId, 'follow-1b: the desk closes this test window', null, null);
      expect(out).toMatchObject({ status: 'cancelled' });
      expect((await row(lot)).s).toBe('published');
    }, 60_000);
  });

  // ---------------------------------------------------------------- I4 ----------------------------------------------------------------
  describe('I4 · repost is idempotent (Law 3)', () => {
    it('two reposts with the SAME key → one transition, the same body, one audit row, one price-history row', async () => {
      const id = await listing('expired', { expiresAt: new Date(Date.now() - 86_400_000).toISOString() });
      const before = await row(id);
      const k = key();
      const send = () => request(http).post(`/v1/listings/${id}/repost`).set({ ...ownerAuth, 'Idempotency-Key': k }).send({ durationDays: 5, newPriceMinor: '650000' });
      const a = await send();
      const b = await send();
      expect(a.status).toBeLessThan(300);
      expect(b.status).toBe(a.status);
      expect(a.body.data).toMatchObject({ id, status: 'published', priceMinor: '650000' });
      expect(typeof a.body.data.expiresAt).toBe('string');
      expect(b.body.data).toEqual(a.body.data);
      const after = await row(id);
      expect(after).toMatchObject({ s: 'published', p: '650000' });
      expect(after.version).toBe(before.version + 1);                                   // ONE write
      const n = async (sql: string) => (await admin.query(sql, [id])).rows[0].n;
      expect(await n(`SELECT count(*)::int n FROM outbox_events WHERE aggregate_id = $1 AND event_type = 'listing.status_changed'`)).toBe(1);
      expect(await n(`SELECT count(*)::int n FROM audit_log WHERE entity_id = $1 AND action = 'listing.reposted'`)).toBe(1);
      expect(await n(`SELECT count(*)::int n FROM listing_price_history WHERE listing_id = $1`)).toBe(1);
    });

    it('no Idempotency-Key → 400 by name; the listing did not move', async () => {
      const id = await listing('expired', { expiresAt: new Date(Date.now() - 86_400_000).toISOString() });
      const r = await request(http).post(`/v1/listings/${id}/repost`).set(ownerAuth).send({ durationDays: 5 });
      expect(r.status).toBe(400);
      // The same refusal as the extend / archive siblings (BadRequestError 'Idempotency-Key header required'); the envelope's
      // message is localised by code ('error.BAD_REQUEST'), so the client reads the CODE.
      expect(r.body?.error?.code).toBe('BAD_REQUEST');
      expect((await row(id)).s).toBe('expired');
    });
  });
});
