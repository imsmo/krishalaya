// apps/admin-api/src/modules/moderation-queue/__tests__/follow3-prior-status-immutable.integration.spec.ts · PC-56 FOLLOW-3 G-6, real Postgres.
// 0264: a hold order's prior_status (0263) cannot change after the insert — for the owner and for kv_admin alike — while every other column
// and a same-value write are untouched. Seed 0032: the hold notice is read from ui_messages in the seller's language, {until} filled.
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

run('PC-56 FOLLOW-3 · prior_status is immutable (0264) and the hold notice comes from ui_messages (seed 0032) — integration', () => {
  let pool: AdminPool; let inspect: Pool; let svc: ListingModerationService; let repo: ModerationQueueRepository;
  const actor = { userId: randomUUID(), roles: ['platform_trust_safety'], amr: ['hwk'], authTimeSec: Math.floor(Date.now() / 1000), sessionId: '',
    permissions: new Set(['moderation.listing.hold']), ip: '10.0.0.1', requestId: 'itest-follow3' } as any;
  let tenantId = ''; let sellerId = ''; let productId = ''; let categoryId = '';
  const REASON = 'Photos do not match the produce described; held for a desk check before buyers see it again.';
  const listing = async (st: 'published' | 'paused') => (await inspect.query(
    `INSERT INTO listings (tenant_id, seller_user_id, product_id, category_id, title, quantity_total, quantity_available, min_order_qty, unit_code, price_minor, currency_code, status, visibility)
     VALUES ($1, $2, $3, $4, 'Follow-3 lot', 10, 10, 1, 'quintal', 600000, 'INR', $5::listing_status, 'public') RETURNING id`, [tenantId, sellerId, productId, categoryId, st])).rows[0].id as string;

  beforeAll(async () => {
    const config = new AdminConfig({ NODE_ENV: 'test', DATABASE_ADMIN_URL: APP_URL, ADMIN_JWT_SECRET: 's'.repeat(40) });
    pool = new AdminPool(config);
    repo = new ModerationQueueRepository(pool);
    svc = new ListingModerationService(pool, new AdminAuditWriter(pool), repo);
    inspect = new Pool({ connectionString: APP_URL });
    tenantId = await makeTenant(inspect);
    sellerId = await makeUser(inspect);
    const code = 'cf3' + randomUUID().replace(/-/g, '').slice(0, 12);
    const cat = (await inspect.query(`INSERT INTO categories (code, default_name, path, depth, is_active) VALUES ($1::text, 'Follow-3 Category', $1::text::ltree, 1, true) RETURNING id`, [code])).rows[0].id;
    await inspect.query(`INSERT INTO units (code, default_name, unit_class, is_active) VALUES ('quintal', 'Quintal', 'mass', true) ON CONFLICT (code) DO NOTHING`);
    const product = (await inspect.query(`INSERT INTO products (category_id, default_name, default_unit, is_active) VALUES ($1, 'Follow-3 Groundnut', 'quintal', true) RETURNING id`, [cat])).rows[0].id;
    productId = product; categoryId = cat;
  }, 30000);

  afterAll(async () => { await inspect?.end(); await pool?.onModuleDestroy(); });

  const errOf = async (p: Promise<unknown>) => { try { await p; return null; } catch (e) { return e as { code?: string; message: string }; } };

  it('0264: no UPDATE may change a hold order\'s prior_status — not paused → published, not → NULL — for the owner or for kv_admin', async () => {
    const id = await listing('paused');
    const h: any = await svc.hold(actor, id, { source: 'spot_audit', reason: REASON, languageCode: 'en' } as any);
    for (const to of ['published', null]) {
      const e = await errOf(inspect.query(`UPDATE listing_moderation_orders SET prior_status = $2::listing_status WHERE id = $1`, [h.orderId, to]));
      expect(e?.code).toBe('23514');
      expect(e?.message).toMatch(/^\[LMO_PRIOR_STATUS_IMMUTABLE\]/);
    }
    const c = await inspect.connect();
    try {
      await c.query('BEGIN');
      await c.query('SET LOCAL ROLE kv_admin');
      // the order is FORCE-RLS (0150): kv_admin sees it under its tenant — proven first, so the refusal below is not a 0-row UPDATE
      await c.query(`SELECT set_config('app.tenant_id', $1, true)`, [tenantId]);
      expect((await c.query(`SELECT count(*)::int n FROM listing_moderation_orders WHERE id = $1`, [h.orderId])).rows[0].n).toBe(1);
      const e = await errOf(c.query(`UPDATE listing_moderation_orders SET prior_status = 'published' WHERE id = $1`, [h.orderId]));
      expect([e?.code, /LMO_PRIOR_STATUS_IMMUTABLE/.test(e?.message ?? '')]).toEqual(['23514', true]);
    } finally { await c.query('ROLLBACK'); c.release(); }
    expect((await inspect.query(`SELECT prior_status::text p FROM listing_moderation_orders WHERE id = $1`, [h.orderId])).rows[0].p).toBe('paused');
    // and the release still reads it: the listing goes back to paused
    expect(((await svc.release(actor, id, { reason: REASON, languageCode: 'en' } as any)) as any).status).toBe('paused');
  });

  it('0264 touches only prior_status: setting it to the SAME value, and updating another column, still work', async () => {
    const id = await listing('published');
    const h: any = await svc.hold(actor, id, { source: 'spot_audit', reason: REASON, languageCode: 'en' } as any);
    await inspect.query(`UPDATE listing_moderation_orders SET prior_status = 'published' WHERE id = $1`, [h.orderId]);
    const r = await inspect.query(`UPDATE listing_moderation_orders SET checker_note = 'follow3-check' WHERE id = $1`, [h.orderId]);
    expect(r.rowCount).toBe(1);
    expect((await inspect.query(`SELECT prior_status::text p, checker_note FROM listing_moderation_orders WHERE id = $1`, [h.orderId])).rows[0]).toEqual({ p: 'published', checker_note: 'follow3-check' });
  });

  it('seed 0032: the HOLD notice is the seller\'s language from ui_messages, with the real deadline in it', async () => {
    const hi = (await inspect.query(`SELECT text FROM ui_messages WHERE key = 'moderation.notice.hold.under_review' AND language_code = 'hi'`)).rows[0]?.text as string;
    expect(hi).toContain('{until}');
    const id = await listing('published');
    const h: any = await svc.hold(actor, id, { source: 'spot_audit', reason: REASON, languageCode: 'hi' } as any);
    const n = (await inspect.query(
      `SELECT n.body, n.language_code FROM moderation_action_notices n WHERE n.order_id = $1 AND n.recipient_kind = 'subject_owner'`, [h.orderId])).rows[0];
    expect(n).toEqual({ body: `${REASON}\n\n${hi.replace('{until}', h.holdSlaDueAt)}`, language_code: 'hi' });
  });
});
