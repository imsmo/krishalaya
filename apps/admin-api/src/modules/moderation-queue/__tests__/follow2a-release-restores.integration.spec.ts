// apps/admin-api/src/modules/moderation-queue/__tests__/follow2a-release-restores.integration.spec.ts · PC-56 FOLLOW-2a (H-Q1, 0263),
// real Postgres. The desk's HOLD records the status it took; its RELEASE gives it back: a paused listing goes back to paused, a published
// one to published, and a hold placed before 0263 (prior_status NULL) releases to published, as before. The seller is told which, in
// their language, from ui_messages (seed core/0031). 0263's widened guard refuses `held → paused` to anyone who has not named the desk.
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

run('PC-56 FOLLOW-2a · a release gives back what the hold took (integration, real Postgres + 0263)', () => {
  let pool: AdminPool; let inspect: Pool; let svc: ListingModerationService; let repo: ModerationQueueRepository;
  const actor = { userId: randomUUID(), roles: ['platform_trust_safety'], amr: ['hwk'], authTimeSec: Math.floor(Date.now() / 1000), sessionId: '',
    permissions: new Set(['moderation.listing.hold']), ip: '10.0.0.1', requestId: 'itest-follow2a' } as any;
  let tenantId = ''; let sellerId = ''; let productId = ''; let categoryId = '';
  const REASON = 'Photos do not match the produce described; held for a desk check before buyers see it again.';
  const status = async (id: string) => (await inspect.query(`SELECT status::text s, held_at FROM listings WHERE id = $1`, [id])).rows[0];
  const listing = async (st: 'published' | 'paused') => (await inspect.query(
    `INSERT INTO listings (tenant_id, seller_user_id, product_id, category_id, title, quantity_total, quantity_available, min_order_qty, unit_code, price_minor, currency_code, status, visibility)
     VALUES ($1, $2, $3, $4, 'Follow-2a lot', 10, 10, 1, 'quintal', 600000, 'INR', $5::listing_status, 'public') RETURNING id`, [tenantId, sellerId, productId, categoryId, st])).rows[0].id as string;
  const notice = async (id: string) => (await inspect.query(
    `SELECT n.body, n.language_code FROM moderation_action_notices n JOIN listing_moderation_orders o ON o.id = n.order_id
      WHERE o.listing_id = $1 AND o.action = 'release' AND n.recipient_kind = 'subject_owner'`, [id])).rows[0];

  beforeAll(async () => {
    const config = new AdminConfig({ NODE_ENV: 'test', DATABASE_ADMIN_URL: APP_URL, ADMIN_JWT_SECRET: 's'.repeat(40) });
    pool = new AdminPool(config);
    repo = new ModerationQueueRepository(pool);
    svc = new ListingModerationService(pool, new AdminAuditWriter(pool), repo);
    inspect = new Pool({ connectionString: APP_URL });
    tenantId = await makeTenant(inspect);
    sellerId = await makeUser(inspect);
    const code = 'c2a' + randomUUID().replace(/-/g, '').slice(0, 12);
    const cat = (await inspect.query(`INSERT INTO categories (code, default_name, path, depth, is_active) VALUES ($1::text, 'Follow-2a Category', $1::text::ltree, 1, true) RETURNING id`, [code])).rows[0].id;
    await inspect.query(`INSERT INTO units (code, default_name, unit_class, is_active) VALUES ('quintal', 'Quintal', 'mass', true) ON CONFLICT (code) DO NOTHING`);
    const product = (await inspect.query(`INSERT INTO products (category_id, default_name, default_unit, is_active) VALUES ($1, 'Follow-2a Groundnut', 'quintal', true) RETURNING id`, [cat])).rows[0].id;
    productId = product; categoryId = cat;
  }, 30000);

  afterAll(async () => { await inspect?.end(); await pool?.onModuleDestroy(); });

  it('a hold on a PAUSED listing records prior_status = paused, and its release puts it back to PAUSED (never on sale); the notice says so in the seller\'s language', async () => {
    const id = await listing('paused');
    const h: any = await svc.hold(actor, id, { source: 'spot_audit', reason: REASON, languageCode: 'gu' } as any);
    expect((await inspect.query(`SELECT prior_status::text p FROM listing_moderation_orders WHERE id = $1`, [h.orderId])).rows[0].p).toBe('paused');
    expect((await status(id)).s).toBe('held');
    const out: any = await svc.release(actor, id, { reason: REASON, languageCode: 'gu' } as any);
    expect(out.status).toBe('paused');
    expect(await status(id)).toEqual({ s: 'paused', held_at: null });
    const gu = (await inspect.query(`SELECT text FROM ui_messages WHERE key = 'moderation.notice.release.back_to_paused' AND language_code = 'gu'`)).rows[0].text;
    expect(await notice(id)).toEqual({ body: `${REASON}\n\n${gu}`, language_code: 'gu' });
    const aud = (await inspect.query(`SELECT new_value FROM audit_log WHERE entity_id = $1 AND action = 'moderation.listing_released'`, [id])).rows[0].new_value;
    expect(aud.status).toBe('paused');
  });

  it('a hold on a PUBLISHED listing is released to PUBLISHED, with the "live again" sentence', async () => {
    const id = await listing('published');
    await svc.hold(actor, id, { source: 'spot_audit', reason: REASON, languageCode: 'hi' } as any);
    const out: any = await svc.release(actor, id, { reason: REASON, languageCode: 'hi' } as any);
    expect(out.status).toBe('published');
    expect(await status(id)).toEqual({ s: 'published', held_at: null });
    const hi = (await inspect.query(`SELECT text FROM ui_messages WHERE key = 'moderation.notice.release.live_again' AND language_code = 'hi'`)).rows[0].text;
    expect((await notice(id)).body).toBe(`${REASON}\n\n${hi}`);
  });

  it('a LEGACY hold (placed before 0263: prior_status NULL) on a paused listing releases to PUBLISHED, as before', async () => {
    const id = await listing('paused');
    const h: any = await svc.hold(actor, id, { source: 'spot_audit', reason: REASON, languageCode: 'en' } as any);
    // the pre-0263 shape, arranged as the owner: ck_lmo_prior_status is NOT VALID, so only a row written before 0263 can carry NULL —
    // planted here with that one constraint's check off for this one statement (the owner, arranging state).
    const c = await inspect.connect();
    try {
      await c.query('BEGIN');
      const def = (await c.query(`SELECT pg_get_constraintdef(oid) d FROM pg_constraint WHERE conname = 'ck_lmo_prior_status' AND conrelid = 'listing_moderation_orders'::regclass`)).rows[0].d as string;
      await c.query('ALTER TABLE listing_moderation_orders DROP CONSTRAINT ck_lmo_prior_status');
      // PC-56 FOLLOW-3 (0264): prior_status is immutable after insert — the planting owner steps that trigger aside for this one statement too
      await c.query('ALTER TABLE listing_moderation_orders DISABLE TRIGGER trg_lmo_prior_status_immutable');
      await c.query(`UPDATE listing_moderation_orders SET prior_status = NULL WHERE id = $1`, [h.orderId]);
      await c.query('ALTER TABLE listing_moderation_orders ENABLE TRIGGER trg_lmo_prior_status_immutable');
      await c.query(`ALTER TABLE listing_moderation_orders ADD CONSTRAINT ck_lmo_prior_status ${def}`);   // def already ends NOT VALID
      await c.query('COMMIT');
    } catch (e) { await c.query('ROLLBACK'); throw e; } finally { c.release(); }
    const out: any = await svc.release(actor, id, { reason: REASON, languageCode: 'en' } as any);
    expect(out.status).toBe('published');
    expect((await status(id)).s).toBe('published');
  });

  it('a NEW hold order without a prior status is refused by ck_lmo_prior_status (23514); a release order carrying one is too', async () => {
    const id = await listing('published');
    const ins = (action: string, prior: string | null) => inspect.query(
      `INSERT INTO listing_moderation_orders (tenant_id, listing_id, action, source, reason, value_at_stake_minor, actor_admin_id, prior_status)
       VALUES ($1, $2, $3, 'spot_audit', $4, 0, $5, $6::listing_status)`, [tenantId, id, action, REASON, actor.userId, prior]);
    await expect(ins('hold', null)).rejects.toMatchObject({ code: '23514', message: expect.stringContaining('ck_lmo_prior_status') });
    await expect(ins('hold', 'archived')).rejects.toMatchObject({ code: '23514' });
    await expect(ins('release', 'paused')).rejects.toMatchObject({ code: '23514' });
  });

  it('held → paused without the desk\'s name is refused 23514 [LISTING_HELD_BY_PLATFORM] (0263 widened 0258); the listing stays held', async () => {
    const id = await listing('paused');
    await svc.hold(actor, id, { source: 'spot_audit', reason: REASON, languageCode: 'en' } as any);
    await expect(inspect.query(`UPDATE listings SET status = 'paused' WHERE id = $1`, [id]))
      .rejects.toMatchObject({ code: '23514', message: expect.stringContaining('LISTING_HELD_BY_PLATFORM') });
    expect((await status(id)).s).toBe('held');
  });
});
