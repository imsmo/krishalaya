// apps/admin-api/src/modules/moderation-queue/__tests__/follow1b-desk-release.integration.spec.ts · PC-56 FOLLOW-1b (0258), real Postgres.
// Founder D-1 (Q-T1): `held` leaves only through the moderation path. 0258's trigger refuses `held → published` unless the writing
// transaction named the desk (`krishalaya.listing_release = 'moderation'`). This proves, live, that:
//   1. the desk's HOLD → RELEASE still works end to end through ListingModerationService (it names itself);
//   2. the same UPDATE without the desk's name — any other hand, this god-mode connection included — is refused 23514 and the
//      listing stays held;
//   3. naming the WRONG path ('auction') does not release a hold either;
//   4. the desk's name does not leak past its one statement (cleared inside the transaction).
// Runs only when DATABASE_ADMIN_URL is set (the admin-api integration project).
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { AdminConfig } from '../../../core/config/admin-config';
import { AdminPool } from '../../../core/database/admin-pool';
import { AdminAuditWriter } from '../../../core/audit/admin-audit.writer';
import { ModerationQueueRepository } from '../repositories/moderation-queue.repository';
import { ListingModerationService } from '../services/listing-moderation.service';
import { makeTenant, makeUser } from '../../../../test/integration-fixtures';

const APP_URL = process.env.DATABASE_ADMIN_URL ?? process.env.DATABASE_URL;
const run = APP_URL ? describe : describe.skip;

run('PC-56 FOLLOW-1b · only the moderation desk releases a platform hold (integration, real Postgres + 0258)', () => {
  let pool: AdminPool; let inspect: Pool; let svc: ListingModerationService; let repo: ModerationQueueRepository;
  const actor = { userId: randomUUID(), roles: ['platform_trust_safety'], amr: ['hwk'], authTimeSec: Math.floor(Date.now() / 1000), sessionId: '',
    permissions: new Set(['moderation.listing.hold']), ip: '10.0.0.1', requestId: 'itest-follow1b' } as any;
  let tenantId = ''; let sellerId = ''; let listingId = '';
  const REASON = 'Photos do not match the produce described; held for a desk check before buyers see it again.';
  const status = async () => (await inspect.query(`SELECT status::text s, held_at FROM listings WHERE id = $1`, [listingId])).rows[0];

  beforeAll(async () => {
    const config = new AdminConfig({ NODE_ENV: 'test', DATABASE_ADMIN_URL: APP_URL, ADMIN_JWT_SECRET: 's'.repeat(40) });
    pool = new AdminPool(config);
    repo = new ModerationQueueRepository(pool);
    svc = new ListingModerationService(pool, new AdminAuditWriter(pool), repo);
    inspect = new Pool({ connectionString: APP_URL });
    tenantId = await makeTenant(inspect);
    sellerId = await makeUser(inspect);
    const code = 'c1b' + randomUUID().replace(/-/g, '').slice(0, 12);
    const cat = (await inspect.query(`INSERT INTO categories (code, default_name, path, depth, is_active) VALUES ($1::text, 'Follow-1b Category', $1::text::ltree, 1, true) RETURNING id`, [code])).rows[0].id;
    await inspect.query(`INSERT INTO units (code, default_name, unit_class, is_active) VALUES ('quintal', 'Quintal', 'mass', true) ON CONFLICT (code) DO NOTHING`);
    const product = (await inspect.query(`INSERT INTO products (category_id, default_name, default_unit, is_active) VALUES ($1, 'Follow-1b Groundnut', 'quintal', true) RETURNING id`, [cat])).rows[0].id;
    listingId = (await inspect.query(
      `INSERT INTO listings (tenant_id, seller_user_id, product_id, category_id, title, quantity_total, quantity_available, min_order_qty, unit_code, price_minor, currency_code, status, visibility)
       VALUES ($1, $2, $3, $4, 'Follow-1b held lot', 10, 10, 1, 'quintal', 600000, 'INR', 'published', 'public') RETURNING id`, [tenantId, sellerId, product, cat])).rows[0].id;
  }, 30000);

  afterAll(async () => { await inspect?.end(); await pool?.onModuleDestroy(); });

  it('the desk HOLDS (published → held)', async () => {
    const out: any = await svc.hold(actor, listingId, { source: 'spot_audit', reason: REASON, languageCode: 'en' } as any);
    expect(out.ok).toBe(true);
    expect((await status()).s).toBe('held');
  });

  it('a direct UPDATE that does not name the desk is refused 23514 [LISTING_HELD_BY_PLATFORM]; the listing stays held', async () => {
    await expect(inspect.query(`UPDATE listings SET status = 'published' WHERE id = $1`, [listingId]))
      .rejects.toMatchObject({ code: '23514', message: expect.stringContaining('LISTING_HELD_BY_PLATFORM') });
    expect((await status()).s).toBe('held');
  });

  it('naming the WRONG path (auction) does not release a hold either', async () => {
    const c = await inspect.connect();
    try {
      await c.query('BEGIN');
      await c.query(`SELECT set_config('krishalaya.listing_release', 'auction', true)`);
      await expect(c.query(`UPDATE listings SET status = 'published' WHERE id = $1`, [listingId])).rejects.toMatchObject({ code: '23514' });
      await c.query('ROLLBACK');
    } finally { c.release(); }
    expect((await status()).s).toBe('held');
  });

  it('the desk RELEASES (held → published) through its own path, and its name is cleared after the one statement', async () => {
    const out: any = await svc.release(actor, listingId, { reason: REASON, languageCode: 'en' } as any);
    expect(out.ok).toBe(true);
    expect(await status()).toEqual({ s: 'published', held_at: null });
    // the repository clears the setting in the same transaction, straight after its UPDATE
    const leak = await pool.withTx(async (c) => {
      await repo.applyRelease(c, randomUUID(), actor.userId);          // no such row: the statement touches nothing
      return (await c.query(`SELECT current_setting('krishalaya.listing_release', true) AS v`)).rows[0].v;
    });
    expect(leak).toBe('');
  });
});
