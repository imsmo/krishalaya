// apps/api/src/__tests__/follow2a-support-desk.integration.spec.ts · PC-56 FOLLOW-2a · real AppModule over HTTP + real Postgres (0262, 0263).
//
// F8-Q1 = A, F8-Q2 = yes (lead-applied 2026-12-05): the support desk (support_agent; dispute.resolve, order.refund, review.moderate) is the
// PLATFORM's. This proves, live:
//   1. as a REAL kv_app login (DATABASE_URL — not `SET ROLE` from the owner), the database refuses a support_agent seat becoming active
//      (insert, approval, a row moved onto the role, an un-delete) and a live override GRANT of each of the three keys — 23514, named
//      SUPPORT_DESK_IS_PLATFORM, ahead of 0199's checker gate. A DENY override stays allowed;
//   2. the realm is read from session_user (REVIEW-1 G2-F7): a superuser-owned SECURITY DEFINER called by kv_app does NOT carry the
//      exemption; the owner login (the admin realm, as the runbook's kv_admin is) still seats one;
//   3. over HTTP, a tenant_admin's role assign, add-directly and override grant answer 409 SUPPORT_DESK_IS_PLATFORM and write nothing;
//   4. (0263, H-Q1) a seller cannot move a held listing to paused without the desk's name — 23514 [LISTING_HELD_BY_PLATFORM]; with it, the
//      edge exists for the desk's release.
import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import type { INestApplication } from '@nestjs/common';
import { Pool } from 'pg';
import { bootstrapE2EApp, mintToken } from '../../test/e2e/bootstrap';
import { makeTenant, makeUser } from '../../test/helpers/fixtures';
import { RoleCacheService } from '../core/rbac/role-cache.service';

const APP_URL = process.env.DATABASE_URL;
const ADMIN_URL = process.env.DATABASE_ADMIN_URL;
const run = APP_URL && ADMIN_URL ? describe : describe.skip;
const REFUSAL = 'SUPPORT_DESK_IS_PLATFORM';
const REASON = 'Seating a dispute desk agent for this organisation';

run('PC-56 FOLLOW-2a · the support desk belongs to the platform (integration, real AppModule over HTTP, 0262 + 0263)', () => {
  let app: INestApplication; let admin: Pool; let appPool: Pool; let base = ''; let roleCache: RoleCacheService;
  const T = randomUUID();
  let A = ''; let A2 = ''; let S = ''; let X = ''; let F = '';
  let deskRoleId = ''; let farmerRoleId = ''; let fUtr = ''; let xUtr = ''; let sUtr = '';
  const tok: Record<string, string> = {};

  const q1 = async (sql: string, p: unknown[] = []) => (await admin.query(sql, p)).rows[0];
  /** One statement as the REAL kv_app login, in this organisation and person's session → 'ok:<rows>' or '<SQLSTATE>[:<CODE>]'. */
  const asApp = async (userId: string, sql: string, p: unknown[] = [], gucs: Record<string, string> = {}): Promise<string> => {
    const c = await appPool.connect();
    try {
      await c.query('BEGIN');
      await c.query(`SELECT set_config('app.tenant_id',$1,true), set_config('app.user_id',$2,true)`, [T, userId]);
      for (const [k, v] of Object.entries(gucs)) await c.query(`SELECT set_config($1,$2,true)`, [k, v]);
      const r = await c.query(sql, p); return `ok:${r.rowCount}`;
    } catch (e) {
      const m = /\[([A-Z_]+)\]/.exec(String((e as Error).message)); return `${(e as { code?: string }).code}${m ? `:${m[1]}` : ''}`;
    } finally { await c.query('ROLLBACK').catch(() => undefined); c.release(); }
  };
  const api = async (who: string, method: string, path: string, body?: unknown, idemKey?: string) => {
    const res = await fetch(`${base}/v1/${path}`, { method, headers: { 'content-type': 'application/json', authorization: `Bearer ${tok[who]}`, 'x-tenant-id': T, ...(idemKey ? { 'idempotency-key': idemKey } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body) });
    const json = (await res.json().catch(() => ({}))) as { data?: unknown; error?: { code?: string } };
    return { status: res.status, code: json.error?.code ?? null };
  };
  const deskSeats = async () => Number((await q1(`SELECT count(*)::int n FROM user_tenant_roles WHERE tenant_id = $1 AND role_id = $2`, [T, deskRoleId])).n);

  beforeAll(async () => {
    process.env.JOBS_ENABLED = 'false'; process.env.RELAY_ENABLED = 'false';
    admin = new Pool({ connectionString: ADMIN_URL });
    appPool = new Pool({ connectionString: APP_URL });
    // the premise: the app pool really is the kv_app LOGIN (session_user), not the owner
    expect((await appPool.query('SELECT session_user::text s, current_user::text c')).rows[0]).toEqual({ s: 'kv_app', c: 'kv_app' });
    await makeTenant(admin, T, `F2A ${T.slice(0, 4)}`);
    A = await makeUser(admin); A2 = await makeUser(admin); S = await makeUser(admin); X = await makeUser(admin); F = await makeUser(admin);
    deskRoleId = (await q1(`SELECT id FROM roles WHERE code = 'support_agent'`)).id;
    farmerRoleId = (await q1(`SELECT id FROM roles WHERE code = 'farmer'`)).id;
    // fixtures arrange state AS THE OWNER (the admin realm), never through the tenant realm
    const role = async (u: string, code: string, active: boolean) => (await q1(
      `INSERT INTO user_tenant_roles (user_id, tenant_id, role_id, is_active, approved_at) SELECT $1, $2, id, $4, CASE WHEN $4 THEN now() END FROM roles WHERE code = $3 RETURNING id`, [u, T, code, active])).id as string;
    await role(A, 'tenant_admin', true); await role(A2, 'tenant_admin', true);
    fUtr = await role(F, 'farmer', true);
    xUtr = await role(X, 'support_agent', false);          // a PENDING desk row (predates 0262's wall in spirit)
    app = await bootstrapE2EApp();
    await app.listen(0, '127.0.0.1');
    base = `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}`;
    roleCache = app.get(RoleCacheService);
    for (const [who, u] of [['A', A], ['A2', A2]] as const) {
      await roleCache.invalidate(u, T);
      const acc = await roleCache.effectiveAccess(u, T);
      tok[who] = mintToken(app, { userId: u, tenantId: T, perms: [...acc.permissions], roles: [...acc.roles] });
    }
  }, 240_000);

  afterAll(async () => {
    await admin?.query(`UPDATE user_tenant_roles SET is_active = false, revoked_at = now(), revoked_by = $2, revoke_reason = 'FOLLOW-2a spec teardown' WHERE tenant_id = $1 AND role_id = $3 AND revoked_at IS NULL`, [T, A, deskRoleId]).catch(() => undefined);
    await app?.close(); await appPool?.end(); await admin?.end();
  });

  it('as kv_app: no active support_agent row is born, approved, moved onto or un-deleted — 23514 SUPPORT_DESK_IS_PLATFORM', async () => {
    expect(await asApp(A, `INSERT INTO user_tenant_roles (user_id, tenant_id, role_id, is_active, approved_at) VALUES ($1, $2, $3, true, now())`, [S, T, deskRoleId])).toBe(`23514:${REFUSAL}`);
    expect(await asApp(A, `UPDATE user_tenant_roles SET is_active = true, approved_at = now(), approved_by = $2 WHERE id = $1`, [xUtr, A])).toBe(`23514:${REFUSAL}`);
    expect(await asApp(A, `UPDATE user_tenant_roles SET role_id = $2 WHERE id = $1`, [fUtr, deskRoleId])).toBe(`23514:${REFUSAL}`);
    const ghost = await makeUser(admin);
    const ghostUtr = (await q1(`INSERT INTO user_tenant_roles (user_id, tenant_id, role_id, is_active, approved_at, deleted_at) VALUES ($1, $2, $3, true, now(), now()) RETURNING id`, [ghost, T, deskRoleId])).id;
    expect(await asApp(A, `UPDATE user_tenant_roles SET deleted_at = NULL WHERE id = $1`, [ghostUtr])).toBe(`23514:${REFUSAL}`);
    // the wall is narrow: a pending row is no grant, and a farmer row is untouched
    expect(await asApp(A, `INSERT INTO user_tenant_roles (user_id, tenant_id, role_id, is_active) VALUES ($1, $2, $3, false)`, [S, T, deskRoleId])).toBe('ok:1');
    expect(await asApp(A, `UPDATE user_tenant_roles SET role_id = $2 WHERE id = $1`, [fUtr, farmerRoleId])).toBe('ok:1');
  });

  it('the owner (admin realm) still seats one — the runbook path; and a removal is always allowed', async () => {
    sUtr = (await q1(`INSERT INTO user_tenant_roles (user_id, tenant_id, role_id, is_active, approved_at) VALUES ($1, $2, $3, true, now()) RETURNING id`, [S, T, deskRoleId])).id;
    expect(await q1(`SELECT is_active FROM user_tenant_roles WHERE id = $1`, [sUtr])).toEqual({ is_active: true });
    // kv_app may still take it away (the refusing direction)
    expect(await asApp(A, `UPDATE user_tenant_roles SET is_active = false, revoked_at = now(), revoked_by = $2, revoke_reason = 'removed by the organisation' WHERE id = $1`, [sUtr, A])).toBe('ok:1');
  });

  it('G2-F7: the realm is the LOGIN — a superuser-owned SECURITY DEFINER called by kv_app does not carry the exemption', async () => {
    const fn = `f2a_definer_${randomUUID().replace(/-/g, '').slice(0, 8)}`;
    await admin.query(`CREATE FUNCTION ${fn}(u uuid, t uuid, r uuid) RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS
      $$ INSERT INTO user_tenant_roles (user_id, tenant_id, role_id, is_active, approved_at) VALUES (u, t, r, true, now()) $$`);
    try {
      await admin.query(`GRANT EXECUTE ON FUNCTION ${fn}(uuid, uuid, uuid) TO kv_app`);
      const owner = (await q1(`SELECT r.rolsuper FROM pg_proc p JOIN pg_roles r ON r.oid = p.proowner WHERE p.proname = $1`, [fn])).rolsuper;
      expect(owner).toBe(true);   // the probe is only meaningful when the definer's owner is a superuser
      const who = await makeUser(admin);
      expect(await asApp(A, `SELECT ${fn}($1, $2, $3)`, [who, T, deskRoleId])).toBe(`23514:${REFUSAL}`);
    } finally { await admin.query(`DROP FUNCTION IF EXISTS ${fn}(uuid, uuid, uuid)`); }
  });

  it('as kv_app: a live override GRANT of each desk key is refused by name (before 0199\'s checker gate); a DENY is allowed', async () => {
    for (const key of ['dispute.resolve', 'order.refund', 'review.moderate']) {
      expect(await asApp(A, `INSERT INTO staff_permission_overrides (user_tenant_role_id, permission_code, is_granted, reason) VALUES ($1, $2, true, $3)`, [fUtr, key, REASON]))
        .toBe(`23514:${REFUSAL}`);
    }
    expect(await asApp(A, `INSERT INTO staff_permission_overrides (user_tenant_role_id, permission_code, is_granted, reason) VALUES ($1, 'order.refund', false, $2)`, [fUtr, REASON])).toBe('ok:1');
    // a deny turned into a grant (an UPDATE) is refused too
    await admin.query(`INSERT INTO staff_permission_overrides (user_tenant_role_id, permission_code, is_granted, reason) VALUES ($1, 'review.moderate', false, $2)`, [fUtr, REASON]);
    expect(await asApp(A, `UPDATE staff_permission_overrides SET is_granted = true WHERE user_tenant_role_id = $1 AND permission_code = 'review.moderate'`, [fUtr])).toBe(`23514:${REFUSAL}`);
  });

  it('the owner (admin realm) is not refused by the desk-key wall (0199\'s own checker gate still speaks for itself)', async () => {
    const c = await admin.connect();
    try {
      await c.query('BEGIN');
      const r = await c.query(`INSERT INTO staff_permission_overrides (user_tenant_role_id, permission_code, is_granted, reason) VALUES ($1, 'review.moderate', true, $2)`, [sUtr, REASON])
        .then(() => 'ok', (e) => String((e as Error).message));
      expect(r).not.toContain(REFUSAL);
    } finally { await c.query('ROLLBACK'); c.release(); }
  });

  it('over HTTP: assign, add-directly and an override grant answer 409 SUPPORT_DESK_IS_PLATFORM and write nothing', async () => {
    const before = await deskSeats();
    const who = await makeUser(admin);
    expect(await api('A', 'POST', 'rbac/assignments', { userId: who, roleCode: 'support_agent' }, `idem-${randomUUID()}`)).toEqual({ status: 409, code: REFUSAL });
    expect(await api('A', 'POST', 'team/staff', { phone: '+919812377001', roleCode: 'support_agent', reason: REASON }, `idem-${randomUUID()}`)).toEqual({ status: 409, code: REFUSAL });
    expect(await api('A', 'POST', 'rbac/overrides', { userTenantRoleId: fUtr, permissionCode: 'dispute.resolve', isGranted: true, reason: REASON })).toEqual({ status: 409, code: REFUSAL });
    expect(await deskSeats()).toBe(before);
    expect(Number((await q1(`SELECT count(*)::int n FROM users WHERE phone = '+919812377001'`)).n)).toBe(0);
    expect(Number((await q1(`SELECT count(*)::int n FROM staff_override_proposals WHERE user_tenant_role_id = $1`, [fUtr])).n)).toBe(0);
  });

  it('0263: a seller (kv_app) cannot move a HELD listing to paused without the desk\'s name — 23514 [LISTING_HELD_BY_PLATFORM]', async () => {
    const code = 'f2a' + randomUUID().replace(/-/g, '').slice(0, 12);
    const cat = (await q1(`INSERT INTO categories (code, default_name, path, depth, is_active) VALUES ($1::text, 'Follow-2a Category', $1::text::ltree, 1, true) RETURNING id`, [code])).id;
    await admin.query(`INSERT INTO units (code, default_name, unit_class, is_active) VALUES ('quintal', 'Quintal', 'mass', true) ON CONFLICT (code) DO NOTHING`);
    const product = (await q1(`INSERT INTO products (category_id, default_name, default_unit, is_active) VALUES ($1, 'Follow-2a Groundnut', 'quintal', true) RETURNING id`, [cat])).id;
    const listingId = (await q1(
      `INSERT INTO listings (tenant_id, seller_user_id, product_id, category_id, title, quantity_total, quantity_available, min_order_qty, unit_code, price_minor, currency_code, status, visibility)
       VALUES ($1, $2, $3, $4, 'Follow-2a paused lot', 10, 10, 1, 'quintal', 600000, 'INR', 'paused', 'public') RETURNING id`, [T, F, product, cat])).id;
    // the desk's hold, arranged as the owner (admin-api writes it in production)
    const orderId = (await q1(`INSERT INTO listing_moderation_orders (tenant_id, listing_id, action, source, reason, value_at_stake_minor, actor_admin_id, prior_status)
      VALUES ($1, $2, 'hold', 'spot_audit', 'Photos do not match the produce described here.', 0, $3, 'paused') RETURNING id`, [T, listingId, randomUUID()])).id;
    await admin.query(`UPDATE listings SET status = 'held', held_at = now(), hold_sla_due_at = now() + interval '4 hours', hold_order_id = $2 WHERE id = $1`, [listingId, orderId]);
    expect(await asApp(F, `UPDATE listings SET status = 'paused' WHERE id = $1`, [listingId])).toBe('23514:LISTING_HELD_BY_PLATFORM');
    expect(await asApp(F, `UPDATE listings SET status = 'paused' WHERE id = $1`, [listingId], { 'krishalaya.listing_release': 'auction' })).toBe('23514:LISTING_HELD_BY_PLATFORM');
    expect((await q1(`SELECT status::text s FROM listings WHERE id = $1`, [listingId])).s).toBe('held');
    // the edge exists for the desk (moderation named) — rolled back by asApp
    expect(await asApp(F, `UPDATE listings SET status = 'paused', held_at = NULL, hold_sla_due_at = NULL, hold_order_id = NULL WHERE id = $1`, [listingId], { 'krishalaya.listing_release': 'moderation' })).toBe('ok:1');
  });
});
