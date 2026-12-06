// apps/api/src/__tests__/harden1b-definers-erasure-consent.integration.spec.ts
// PC-56 HARDEN-1b (migration 0261) — DEFINERS, ERASURE AND CONSENT TRUST NO ONE. Each REVIEW-1 finding the brief names is a probe here,
// run live against the real schema, the refusal asserted by its SQLSTATE and its name:
//   • H-5 (G3-F-01) the partition definers: kv_app / kv_relay may not call the sync_* procedures (42501); kv_app may not call
//     ensure_partitions; kv_relay keeps ensure_partitions (the worker's hourly job — the survey's one runtime caller) but only for a
//     bounded runway; the OWNER calling sync_partition_privileges('ledger_entries','wallet_accounts') is refused (not a partition);
//     ensure_partitions still creates partitions, and a NEW ledger_entries partition refuses TRUNCATE; no public definer is PUBLIC-executable.
//   • H-6 (G1-F7, G3-F-08) every public definer searches pg_temp last; G1's false-evidence probe through kv_payout_forget_close is refused.
//   • H-7 (G3-F-02) the erasure request row: kv_app may not rewrite user_id or the cooling date; the owner is refused by the trigger too;
//     illegal status jumps are refused, legal ones pass; RLS shows kv_app its own person's and its members' requests only.
//   • H-8 (G3-F-09) a person with a wage line still on the retry ladder: the figures say pending_earnings, the handler BLOCKS, and the
//     executor refuses BY NAME (PENDING_EARNINGS) even if a caller skipped the check.
//   • H-9 (G2-F2) credit_score_consents: RLS (another person's consent is invisible to kv_app), no app-role writer, expires_at required.
//   • H-10 the leftover grants, as a table.
// Arranging runs on the ADMIN (owner) pool; every probe of a role's power runs AS that role (SET LOCAL ROLE) in its own transaction.
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { makeTenant, makeUser } from '../../test/helpers/fixtures';
import { ErasureReadyHandler } from '../modules/identity/events/handlers/erasure-ready.handler';
import { TxContext } from '../core/database/unit-of-work';

const APP_URL = process.env.DATABASE_URL;
const ADMIN_URL = process.env.DATABASE_ADMIN_URL;
const run = APP_URL ? describe : describe.skip;

type Outcome = { code: string | null; message: string | null; rows: any[] };

run('PC-56 HARDEN-1b · 0261 · definers, erasure and consent trust no one (integration, real Postgres)', () => {
  let admin: Pool;
  const tenantA = randomUUID(); const tenantB = randomUUID();
  const person = randomUUID();      // a member of tenant A, with an erasure request
  const other = randomUUID();       // a member of tenant B only
  const worker = randomUUID();      // owed a wage (H-8)
  const employer = randomUUID();
  let partnerId = '';
  const dsrs: string[] = [];

  /** One statement AS a role, in its own transaction. commit=false rolls back even on success (a probe that must leave nothing). */
  const as = async (role: string | null, sql: string, params: unknown[] = [], opts: { tenant?: string; user?: string; commit?: boolean; pre?: string[] } = {}): Promise<Outcome> => {
    const c = await admin.connect();
    try {
      await c.query('BEGIN');
      if (role) await c.query(`SET LOCAL ROLE ${role}`);
      if (opts.tenant) await c.query(`SELECT set_config('app.tenant_id', $1, true)`, [opts.tenant]);
      if (opts.user) await c.query(`SELECT set_config('app.user_id', $1, true)`, [opts.user]);
      for (const p of opts.pre ?? []) await c.query(p);
      const r = await c.query(sql, params as any[]);
      await c.query(opts.commit === false ? 'ROLLBACK' : 'COMMIT');
      return { code: null, message: null, rows: r.rows };
    } catch (e: any) {
      await c.query('ROLLBACK').catch(() => undefined);
      return { code: e.code ?? null, message: e.message ?? null, rows: [] };
    } finally { c.release(); }
  };
  const one = async (sql: string, params: unknown[] = []) => (await admin.query(sql, params as any[])).rows[0];
  const member = (u: string, t: string) => admin.query(
    `INSERT INTO user_tenant_roles (id, user_id, tenant_id, role_id, kyc_status, is_active)
     SELECT gen_random_uuid(), $1, $2, r.id, 'verified', true FROM roles r WHERE r.code='farmer'
     ON CONFLICT (user_id, tenant_id, role_id) DO NOTHING`, [u, t]);
  /** An erasure request, arranged as the owner; `cooled` = its 90 days are behind it (the dpdp1 spec's fixture shape). */
  const newDsr = async (u: string, o: { status?: string; cooled?: boolean; type?: string } = {}): Promise<string> => {
    const id = randomUUID();
    await admin.query(
      `INSERT INTO data_subject_requests (id, user_id, request_type, status, cooling_ends_at)
       VALUES ($1,$2,$3,'open', CASE WHEN $4::boolean THEN now() - interval '1 day' ELSE now() + interval '90 days' END)`,
      [id, u, o.type ?? 'erasure', o.cooled ?? false]);
    if (o.status && o.status !== 'open') {
      const path: Record<string, string[]> = { in_progress: ['in_progress'], blocked: ['in_progress', 'blocked'], completed: ['in_progress', 'completed'], rejected: ['rejected'] };
      for (const s of path[o.status]) {
        await admin.query(`UPDATE data_subject_requests SET status=$2::varchar, blocked_reasons = CASE WHEN $2::varchar = 'blocked' THEN '["open_orders"]'::jsonb ELSE NULL END,
                                  rejection_ground = CASE WHEN $2::varchar = 'rejected' THEN 'legal_hold' ELSE rejection_ground END,
                                  completed_at = CASE WHEN $2::varchar = 'completed' THEN now() ELSE completed_at END WHERE id=$1`, [id, s]);
      }
    }
    dsrs.push(id);
    return id;
  };

  beforeAll(async () => {
    admin = new Pool({ connectionString: ADMIN_URL ?? APP_URL });
    await makeTenant(admin, tenantA, 'H1B-A'); await makeTenant(admin, tenantB, 'H1B-B');
    for (const u of [person, other, worker, employer]) await makeUser(admin, u);
    await member(person, tenantA); await member(other, tenantB); await member(worker, tenantA); await member(employer, tenantA);
    partnerId = randomUUID();
    await admin.query(`INSERT INTO financial_partners (id, code, default_name, partner_kind) VALUES ($1, $2, 'H1B partner', 'bank')`, [partnerId, `h1b_${partnerId.slice(0, 8)}`]);
  }, 30000);

  afterAll(async () => {
    // a request this suite opened must not be advanced or erased by another suite's cooling job / re-drive
    for (const id of dsrs) {
      await admin?.query(`UPDATE data_subject_requests SET status='rejected', rejection_ground='legal_hold', blocked_reasons=NULL WHERE id=$1 AND status IN ('open','in_progress','blocked')`, [id]).catch(() => undefined);
    }
    await admin?.end();
  });

  // ── H-5 · the partition definers ────────────────────────────────────────────────────────────────────────────────────────────
  describe('H-5 · partition definers (G3-F-01)', () => {
    it('kv_app and kv_relay calling sync_partition_privileges / sync_partition_rls → 42501; kv_app (and every other app role) calling ensure_partitions → 42501', async () => {
      for (const role of ['kv_app', 'kv_relay']) {
        for (const sql of [`CALL sync_partition_privileges('cart_items', 'ledger_entries')`, `CALL sync_partition_rls('cart_items', 'ledger_entries')`,
                           `CALL sync_partition_privileges('ledger_entries', 'ledger_entries_default')`]) {
          const o = await as(role, sql, [], { commit: false });
          expect([role, sql, o.code]).toEqual([role, sql, '42501']);
          expect(o.message).toMatch(/permission denied for procedure/);
        }
      }
      expect((await as('kv_app', `CALL ensure_partitions(1)`, [], { commit: false })).code).toBe('42501');
      for (const role of ['kv_app', 'kv_admin', 'kv_partner', 'kv_wallet', 'kv_readonly']) {
        const r = await one(`SELECT has_function_privilege($1, 'ensure_partitions(integer)', 'EXECUTE') e,
                                    has_function_privilege($1, 'sync_partition_privileges(text,text)', 'EXECUTE') p,
                                    has_function_privilege($1, 'sync_partition_rls(text,text)', 'EXECUTE') r`, [role]);
        expect([role, r]).toEqual([role, { e: false, p: false, r: false }]);
      }
      // KEPT (the survey's one runtime caller): the worker's hourly ensure-partitions job connects as kv_relay — and it may not ask for an
      // unbounded runway (the bound is checked before any work)
      expect((await one(`SELECT has_function_privilege('kv_relay', 'ensure_partitions(integer)', 'EXECUTE') v`)).v).toBe(true);
      const big = await as('kv_relay', `CALL ensure_partitions(25)`, [], { commit: false });
      expect([big.code, /ENSURE_PARTITIONS_RUNWAY_OUT_OF_RANGE/.test(big.message ?? '')]).toEqual(['22023', true]);
      expect((await as(null, `CALL ensure_partitions(-1)`, [], { commit: false })).code).toBe('22023');
    });

    it('the OWNER calling sync_partition_privileges(\'ledger_entries\', \'wallet_accounts\') is refused — the child is not a partition of the parent; the ledger ACL is untouched', async () => {
      const before = (await one(`SELECT relacl::text a FROM pg_class WHERE oid='wallet_accounts'::regclass`)).a;
      for (const [sql, child] of [
        [`CALL sync_partition_privileges('ledger_entries', 'wallet_accounts')`, 'wallet_accounts'],
        [`CALL sync_partition_privileges('cart_items', 'ledger_entries')`, 'ledger_entries'],
        [`CALL sync_partition_rls('cart_items', 'ledger_entries')`, 'ledger_entries'],
        [`CALL sync_partition_rls('ai_inferences', 'ledger_entries_default')`, 'ledger_entries_default'],   // a partition — of another parent
      ] as const) {
        const o = await as(null, sql, [], { commit: false });
        expect([sql, o.code, /PARTITION_SYNC_NOT_A_PARTITION/.test(o.message ?? '')]).toEqual([sql, '42501', true]);
        expect(o.message).toContain(child);
      }
      expect((await one(`SELECT relacl::text a FROM pg_class WHERE oid='wallet_accounts'::regclass`)).a).toBe(before);
      // a real partition of its real parent still syncs (what ensure_partitions and 0260 do)
      expect((await as(null, `CALL sync_partition_privileges('ledger_entries', 'ledger_entries_default')`, [], { commit: false })).code).toBeNull();
      expect((await as(null, `CALL sync_partition_rls('ledger_entries', 'ledger_entries_default')`, [], { commit: false })).code).toBeNull();
    });

    it('ensure_partitions still creates partitions, and a NEW ledger_entries partition refuses TRUNCATE (statement trigger) and carries the narrowed ACL', async () => {
      // An empty future month inside ensure_partitions(3)'s window is dropped and re-made in ONE transaction, then rolled back.
      const c = await admin.connect();
      try {
        await c.query('BEGIN');
        const { rows } = await c.query<{ child: string; n: string }>(
          `SELECT c.relname AS child FROM pg_inherits i JOIN pg_class c ON c.oid = i.inhrelid
            WHERE i.inhparent = 'ledger_entries'::regclass AND c.relname = 'ledger_entries_' || to_char(date_trunc('month', now()) + interval '13 months', 'YYYY_MM')`);
        expect(rows).toHaveLength(1);
        const child = rows[0].child;
        expect(Number((await c.query(`SELECT count(*) n FROM ${child}`)).rows[0].n)).toBe(0);
        await c.query(`DROP TABLE ${child}`);
        await c.query(`CALL ensure_partitions(3)`);
        const made = (await c.query(
          `SELECT c.relispartition p, has_table_privilege('kv_admin', c.oid, 'TRUNCATE') admin_tr, has_table_privilege('kv_admin', c.oid, 'INSERT') admin_ins,
                  has_table_privilege('kv_wallet', c.oid, 'INSERT') wallet_ins, has_table_privilege('kv_app', c.oid, 'INSERT') app_ins,
                  EXISTS (SELECT 1 FROM pg_trigger t WHERE t.tgrelid = c.oid AND t.tgfoid = 'refuse_truncate_money_history()'::regprocedure
                            AND (t.tgtype & 32) <> 0 AND (t.tgtype & 1) = 0) trunc_trigger
             FROM pg_class c WHERE c.relname = $1`, [child])).rows[0];
        expect(made).toEqual({ p: true, admin_tr: false, admin_ins: false, wallet_ins: true, app_ins: false, trunc_trigger: true });
        await c.query('SAVEPOINT s');
        await expect(c.query(`TRUNCATE ${child}`)).rejects.toMatchObject({ code: '42501', message: expect.stringMatching(/MONEY_HISTORY_NO_TRUNCATE/) });
        await c.query('ROLLBACK TO SAVEPOINT s');
      } finally {
        await c.query('ROLLBACK').catch(() => undefined);
        c.release();
      }
      // and EVERY existing ledger_entries partition carries the refusal (0260's set + 0261's backfill)
      const missing = (await admin.query(
        `SELECT c.relname FROM pg_inherits i JOIN pg_class c ON c.oid = i.inhrelid WHERE i.inhparent = 'ledger_entries'::regclass
            AND NOT EXISTS (SELECT 1 FROM pg_trigger t WHERE t.tgrelid = c.oid AND t.tgfoid = 'refuse_truncate_money_history()'::regprocedure)`)).rows;
      expect(missing).toEqual([]);
    }, 240000);

    it('the catalogue: no SECURITY DEFINER in public is executable by PUBLIC (the named exception list is empty)', async () => {
      const rows = (await admin.query(
        `SELECT p.oid::regprocedure::text f FROM pg_proc p WHERE p.prosecdef AND p.pronamespace = 'public'::regnamespace
            AND (p.proacl IS NULL OR EXISTS (SELECT 1 FROM aclexplode(p.proacl) a WHERE a.grantee = 0 AND a.privilege_type = 'EXECUTE'))`)).rows;
      expect(rows).toEqual([]);
    });

    it('a trigger whose SECURITY DEFINER function lost PUBLIC EXECUTE still fires for an app role (why the seven trigger functions could be revoked)', async () => {
      const o = await as('kv_app', `SELECT has_function_privilege('assert_partner_invite_moves()', 'EXECUTE') v`, [], { commit: false });
      expect(o.rows[0].v).toBe(false);
      // a scratch table + definer trigger, all rolled back
      const c = await admin.connect();
      try {
        await c.query('BEGIN');
        await c.query(`CREATE TABLE h1b_probe (id int)`);
        await c.query(`CREATE FUNCTION h1b_probe_trg() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$BEGIN NEW.id := NEW.id + 100; RETURN NEW; END$$`);
        await c.query(`REVOKE EXECUTE ON FUNCTION h1b_probe_trg() FROM PUBLIC`);
        await c.query(`CREATE TRIGGER h1b_probe_t BEFORE INSERT ON h1b_probe FOR EACH ROW EXECUTE FUNCTION h1b_probe_trg()`);
        await c.query(`GRANT INSERT, SELECT ON h1b_probe TO kv_app`);
        await c.query(`SET LOCAL ROLE kv_app`);
        await c.query(`INSERT INTO h1b_probe VALUES (1)`);
        expect((await c.query(`SELECT id FROM h1b_probe`)).rows).toEqual([{ id: 101 }]);
      } finally { await c.query('ROLLBACK').catch(() => undefined); c.release(); }
    });
  });

  // ── H-6 · search_path ───────────────────────────────────────────────────────────────────────────────────────────────────────
  describe('H-6 · every definer searches pg_temp last (G1-F7, G3-F-08)', () => {
    it('the catalogue: every SECURITY DEFINER in public pins search_path = public, pg_temp', async () => {
      const rows = (await admin.query(
        `SELECT p.oid::regprocedure::text f, p.proconfig::text c FROM pg_proc p WHERE p.prosecdef AND p.pronamespace = 'public'::regnamespace
            AND NOT (coalesce(p.proconfig, '{}') @> ARRAY['search_path=public, pg_temp'])`)).rows;
      expect(rows).toEqual([]);
      expect(Number((await one(`SELECT count(*) n FROM pg_proc WHERE prosecdef AND pronamespace = 'public'::regnamespace`)).n)).toBeGreaterThan(100);
    });

    it('G1 probe Q2, now refused: a TEMP payout_provider_erasures saying "deactivated" no longer makes kv_payout_forget_close write DPDP evidence', async () => {
      const dsr = await newDsr(person, { status: 'in_progress', cooled: true });
      const o = await as('kv_relay', `SELECT kv_payout_forget_close($1) AS closed`, [dsr], {
        pre: [`CREATE TEMP TABLE payout_provider_erasures (request_id uuid, status text) ON COMMIT DROP`,
              `INSERT INTO pg_temp.payout_provider_erasures VALUES ('${dsr}', 'deactivated')`],
      });
      expect(o.code).toBeNull();
      expect(o.rows[0].closed).toBe(false);                     // the REAL table has no row for this request
      expect(Number((await one(`SELECT count(*) n FROM dsr_erasure_actions WHERE request_id=$1`, [dsr])).n)).toBe(0);
    });

    it('the same shadow on the executor\'s request read: a TEMP data_subject_requests is not what kv_dsr_erasure_claim reads', async () => {
      const dsr = await newDsr(person, { status: 'in_progress', cooled: true });
      const o = await as('kv_relay', `SELECT status, user_id FROM kv_dsr_erasure_claim($1)`, [dsr], {
        pre: [`CREATE TEMP TABLE data_subject_requests (id uuid, status text, user_id uuid, cooling_ends_at timestamptz, blocked_reasons jsonb, request_type text, deleted_at timestamptz) ON COMMIT DROP`,
              `INSERT INTO pg_temp.data_subject_requests VALUES ('${dsr}', 'in_progress', '${other}', now() - interval '1 day', NULL, 'erasure', NULL)`],
        commit: false,
      });
      expect(o.code).toBeNull();
      expect(o.rows[0]).toEqual({ status: 'in_progress', user_id: person });
    });
  });

  // ── H-7 · the erasure request row ───────────────────────────────────────────────────────────────────────────────────────────
  describe('H-7 · data_subject_requests (G3-F-02, F-15)', () => {
    it('the column grants per role are exactly the survey\'s; nobody but the owner may write user_id, request_type, created_at or cooling_ends_at; nobody DELETEs or TRUNCATEs', async () => {
      const cols = async (role: string, priv: string) => (await one(
        `SELECT COALESCE(string_agg(a.attname, ',' ORDER BY a.attname), '') c FROM pg_attribute a
          WHERE a.attrelid='data_subject_requests'::regclass AND a.attnum > 0 AND NOT a.attisdropped
            AND has_column_privilege($1, 'data_subject_requests', a.attname, $2)`, [role, priv])).c as string;
      expect(await cols('kv_app', 'UPDATE')).toBe('export_job_id,resolution,status,updated_at');
      expect(await cols('kv_relay', 'UPDATE')).toBe('status,updated_at');
      expect(await cols('kv_admin', 'UPDATE')).toBe('acknowledged_at,countersigned_at,countersigned_by,export_media_id,rejection_ground,resolution,scope_computed_at,status,updated_at,updated_by');
      expect(await cols('kv_readonly', 'UPDATE')).toBe('');
      expect(await cols('kv_app', 'INSERT')).toBe('cooling_ends_at,id,request_type,status,user_id');
      for (const r of ['kv_relay', 'kv_admin', 'kv_readonly']) expect([r, await cols(r, 'INSERT')]).toEqual([r, '']);
      for (const r of ['kv_app', 'kv_relay', 'kv_admin', 'kv_readonly']) {
        const t = await one(`SELECT has_table_privilege($1,'data_subject_requests','DELETE') d, has_table_privilege($1,'data_subject_requests','TRUNCATE') tr,
                                    has_table_privilege($1,'data_subject_requests','SELECT') s`, [r]);
        expect([r, t]).toEqual([r, { d: false, tr: false, s: true }]);
      }
      expect(await one(`SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE oid='data_subject_requests'::regclass`))
        .toEqual({ relrowsecurity: true, relforcerowsecurity: true });
    });

    it('kv_app UPDATE of user_id → 42501; moving cooling_ends_at earlier → 42501; and the OWNER is refused by the trigger too (DSR_IMMUTABLE_FIELD / DSR_COOLING_MOVED_EARLIER)', async () => {
      const dsr = await newDsr(person);
      const ctx = { tenant: tenantA, user: person, commit: false };
      expect((await as('kv_app', `UPDATE data_subject_requests SET user_id=$2 WHERE id=$1`, [dsr, other], ctx)).code).toBe('42501');
      expect((await as('kv_app', `UPDATE data_subject_requests SET cooling_ends_at = now() - interval '1 day' WHERE id=$1`, [dsr], ctx)).code).toBe('42501');
      expect((await as('kv_app', `UPDATE data_subject_requests SET request_type='access' WHERE id=$1`, [dsr], ctx)).code).toBe('42501');
      expect((await as('kv_relay', `UPDATE data_subject_requests SET user_id=$2, cooling_ends_at = now() WHERE id=$1`, [dsr, other], { commit: false })).code).toBe('42501');
      expect((await as('kv_admin', `UPDATE data_subject_requests SET cooling_ends_at = now() WHERE id=$1`, [dsr], { commit: false })).code).toBe('42501');
      for (const [sql, name] of [
        [`UPDATE data_subject_requests SET user_id='${other}' WHERE id=$1`, 'DSR_IMMUTABLE_FIELD'],
        [`UPDATE data_subject_requests SET request_type='access', cooling_ends_at=cooling_ends_at WHERE id=$1`, 'DSR_IMMUTABLE_FIELD'],
        [`UPDATE data_subject_requests SET created_at = created_at - interval '91 days' WHERE id=$1`, 'DSR_IMMUTABLE_FIELD'],
        [`UPDATE data_subject_requests SET cooling_ends_at = now() - interval '1 day' WHERE id=$1`, 'DSR_COOLING_MOVED_EARLIER'],
        [`UPDATE data_subject_requests SET cooling_ends_at = NULL WHERE id=$1`, 'DSR_COOLING_MOVED_EARLIER'],
      ] as const) {
        const o = await as(null, sql, [dsr], { commit: false });
        expect([sql, o.code, new RegExp(name).test(o.message ?? '')]).toEqual([sql, '23514', true]);
      }
      // a LATER cooling end is not a shortening (the owner; rolled back)
      expect((await as(null, `UPDATE data_subject_requests SET cooling_ends_at = cooling_ends_at + interval '1 day' WHERE id=$1`, [dsr], { commit: false })).code).toBeNull();
      expect((await one(`SELECT user_id FROM data_subject_requests WHERE id=$1`, [dsr])).user_id).toBe(person);
    });

    it('an illegal status jump is refused (DSR_ILLEGAL_TRANSITION) for kv_app, kv_relay, kv_admin and the owner; completed and rejected are terminal; the legal moves pass', async () => {
      const open = await newDsr(person);
      const ctx = { tenant: tenantA, user: person, commit: false };
      const illegal = async (role: string | null, id: string, to: string, o = {}) => {
        const r = await as(role, `UPDATE data_subject_requests SET status=$2::varchar WHERE id=$1`, [id, to], { commit: false, ...o });
        return [r.code, /DSR_ILLEGAL_TRANSITION|DSR_TERMINAL/.test(r.message ?? '')];
      };
      expect(await illegal('kv_app', open, 'completed', ctx)).toEqual(['23514', true]);     // open → completed skips the cooling and the executor
      expect(await illegal('kv_relay', open, 'completed')).toEqual(['23514', true]);
      expect(await illegal('kv_relay', open, 'blocked')).toEqual(['23514', true]);
      expect(await illegal('kv_admin', open, 'completed')).toEqual(['23514', true]);
      expect(await illegal(null, open, 'completed')).toEqual(['23514', true]);
      const done = await newDsr(person, { status: 'completed', cooled: true });
      for (const to of ['open', 'in_progress', 'blocked', 'rejected']) expect([to, await illegal(null, done, to)]).toEqual([to, ['23514', true]]);
      const summary = await as(null, `UPDATE data_subject_requests SET completed_at = now() - interval '1 year' WHERE id=$1`, [done], { commit: false });
      expect([summary.code, /DSR_TERMINAL/.test(summary.message ?? '')]).toEqual(['23514', true]);
      const rej = await newDsr(person, { status: 'rejected' });
      for (const to of ['open', 'in_progress', 'completed']) expect([to, await illegal('kv_admin', rej, to)]).toEqual([to, ['23514', true]]);
      // the legal moves of the machine (each rolled back): open → in_progress (kv_app, kv_relay), in_progress → blocked → in_progress → completed (owner)
      expect((await as('kv_app', `UPDATE data_subject_requests SET status='in_progress' WHERE id=$1`, [open], ctx)).code).toBeNull();
      expect((await as('kv_relay', `UPDATE data_subject_requests SET status='in_progress' WHERE id=$1`, [open], { commit: false })).code).toBeNull();
      expect((await as(null, `UPDATE data_subject_requests SET status='rejected', rejection_ground='legal_hold' WHERE id=$1`, [open], { commit: false })).code).toBeNull();
      const c = await admin.connect();
      try {
        await c.query('BEGIN');
        await c.query(`UPDATE data_subject_requests SET status='in_progress' WHERE id=$1`, [open]);
        await c.query(`UPDATE data_subject_requests SET status='blocked', blocked_reasons='["open_orders"]' WHERE id=$1`, [open]);
        await c.query(`UPDATE data_subject_requests SET status='blocked', blocked_reasons='["wallet_balance"]' WHERE id=$1`, [open]);   // re-block
        await c.query(`UPDATE data_subject_requests SET status='in_progress', blocked_reasons=NULL WHERE id=$1`, [open]);
        await c.query(`UPDATE data_subject_requests SET status='completed', completed_at=now() WHERE id=$1`, [open]);
        // a completed request may still be countersigned / acknowledged (not a status move)
        await c.query(`UPDATE data_subject_requests SET acknowledged_at=now() WHERE id=$1`, [open]);
      } finally { await c.query('ROLLBACK').catch(() => undefined); c.release(); }
    });

    it('RLS: kv_app sees a request of its own session\'s person, or of a member of its tenant — another tenant\'s person is invisible and cannot be written', async () => {
      const mine = await newDsr(person);
      const theirs = await newDsr(other);
      const sel = async (o: { tenant?: string; user?: string }) =>
        (await as('kv_app', `SELECT id FROM data_subject_requests WHERE id = ANY($1::uuid[]) ORDER BY id`, [[mine, theirs]], { ...o, commit: false })).rows.map((r) => r.id);
      expect(await sel({ tenant: tenantA, user: person })).toEqual([mine]);
      expect(await sel({ tenant: tenantA })).toEqual([mine]);                  // the replica's read (tenant only): A's member
      expect(await sel({ tenant: tenantB })).toEqual([theirs]);
      expect(await sel({ user: other })).toEqual([theirs]);                    // the person's own, whatever the tenant
      expect(await sel({})).toEqual([]);
      // a cross-tenant write: 0 rows touched; an INSERT for a person outside the tenant → 42501 (WITH CHECK)
      const upd = await as('kv_app', `UPDATE data_subject_requests SET status='in_progress' WHERE id=$1 RETURNING id`, [theirs], { tenant: tenantA, user: person, commit: false });
      expect([upd.code, upd.rows]).toEqual([null, []]);
      const ins = await as('kv_app', `INSERT INTO data_subject_requests (id, user_id, request_type, status, cooling_ends_at) VALUES ($1,$2,'erasure','open', now() + interval '90 days')`,
        [randomUUID(), other], { tenant: tenantA, user: person, commit: false });
      expect(ins.code).toBe('42501');
      // the request tier's own INSERT (DataSubjectRequestRepository.insert's columns) still works for the session's person
      const okIns = await as('kv_app', `INSERT INTO data_subject_requests (id, user_id, request_type, status, cooling_ends_at) VALUES ($1,$2,'access','open', NULL)`,
        [randomUUID(), person], { tenant: tenantA, user: person, commit: false });
      expect(okIns.code).toBeNull();
      // kv_admin sees its realm; kv_relay (BYPASSRLS) sees every request
      expect((await as('kv_admin', `SELECT count(*)::int n FROM data_subject_requests WHERE id = ANY($1::uuid[])`, [[mine, theirs]], { commit: false })).rows[0].n).toBe(2);
      expect((await as('kv_relay', `SELECT count(*)::int n FROM data_subject_requests WHERE id = ANY($1::uuid[])`, [[mine, theirs]], { commit: false })).rows[0].n).toBe(2);
    });

    it('the executor already re-checks at execute time: a request whose cooling has not ended is refused, whatever its status says', async () => {
      const dsr = await newDsr(person, { status: 'in_progress', cooled: false });
      const o = await as('kv_relay', `SELECT kv_dsr_erasure_execute($1, $2)`, [dsr, tenantA], { commit: false });
      expect([o.code, /cooling-off of .* has not ended/.test(o.message ?? '')]).toEqual(['55000', true]);
    });
  });

  // ── H-8 · money owed blocks an erasure ──────────────────────────────────────────────────────────────────────────────────────
  describe('H-8 · PENDING_EARNINGS (G3-F-09)', () => {
    it('a person with a wage line still on the retry ladder: figures say pending_earnings, the handler BLOCKS, and the executor refuses BY NAME', async () => {
      // the wage line, arranged as the owner: worker profile → booking → assignment → run → a 'retrying' line
      const wp = randomUUID(); const booking = randomUUID(); const asg = randomUUID(); const runId = randomUUID(); const line = randomUUID();
      await admin.query(`INSERT INTO worker_profiles (id, user_id, tenant_id) VALUES ($1,$2,$3)`, [wp, worker, tenantA]);
      const dt = (await one(`SELECT id FROM lookup_values LIMIT 1`)).id; const sk = (await one(`SELECT id FROM skills LIMIT 1`)).id;
      await admin.query(`INSERT INTO labour_bookings (id, tenant_id, booking_no, employer_user_id, demand_type_id, task_skill_id, start_date, end_date, wage_offered_minor, min_wage_minor, farm_lat, farm_lng, created_by)
                         VALUES ($1,$2,$3,$4,$5,$6,current_date,current_date,50000,40000,22.5,72.9,$4)`, [booking, tenantA, `LB-H1B-${booking.slice(0, 6)}`, employer, dt, sk]);
      await admin.query(`INSERT INTO booking_assignments (id, booking_id, tenant_id, worker_id, wage_minor) VALUES ($1,$2,$3,$4,50000)`, [asg, booking, tenantA, wp]);
      await admin.query(`INSERT INTO labour_wage_runs (id, tenant_id, run_date) VALUES ($1,$2,current_date - 400)`, [runId, tenantA]);
      await admin.query(`INSERT INTO labour_wage_run_lines (id, tenant_id, run_id, booking_id, assignment_id, worker_id, status, next_retry_at, days_confirmed)
                         VALUES ($1,$2,$3,$4,$5,$6,'retrying', now() + interval '1 day', 1)`, [line, tenantA, runId, booking, asg, wp]);
      const dsr = await newDsr(worker, { status: 'in_progress', cooled: true });

      const figures = (await as('kv_relay', `SELECT figures FROM kv_dsr_erasure_claim($1)`, [dsr], { commit: false })).rows[0].figures;
      expect(figures.pending_earnings).toBe(1);
      expect(Object.entries(figures).filter(([k, v]) => k !== 'pending_earnings' && Number(v) !== 0)).toEqual([]);   // nothing else holds it

      // the executor refuses by name even if a caller skipped the check (fails closed)
      const ex = await as('kv_relay', `SELECT kv_dsr_erasure_execute($1, $2)`, [dsr, tenantA], { commit: false });
      expect([ex.code, /PENDING_EARNINGS/.test(ex.message ?? '')]).toEqual(['55000', true]);
      expect((await one(`SELECT phone FROM users WHERE id=$1`, [worker])).phone).not.toMatch(/^erased:/);

      // the REAL handler, on a kv_relay transaction: blocked, the reason named; nothing erased
      const c = await admin.connect();
      try {
        await c.query('BEGIN'); await c.query('SET LOCAL ROLE kv_relay');
        const tx: TxContext = { query: (sql: string, params?: unknown[]) => c.query(sql, params as any[]) as any, tenantId: tenantA, userId: 'system' } as TxContext;
        const outcome = await new ErasureReadyHandler().run({ id: 'h1b', tenantId: tenantA, eventType: 'identity.erasure_ready', aggregateType: 'user', aggregateId: worker,
          payload: { v: 1, dsrId: dsr, userId: worker } } as any, tx);
        expect(outcome).toBe('blocked');
        expect((await c.query(`SELECT status, blocked_reasons FROM data_subject_requests WHERE id=$1`, [dsr])).rows[0])
          .toEqual({ status: 'blocked', blocked_reasons: ['pending_earnings'] });
      } finally { await c.query('ROLLBACK').catch(() => undefined); c.release(); }

      // once the ladder closes the line, the line no longer counts (refusing only — nothing was paid on the person's behalf)
      await admin.query(`UPDATE labour_wage_run_lines SET status='failed', next_retry_at=NULL, attempts=attempts+1 WHERE id=$1`, [line]);
      expect((await as('kv_relay', `SELECT figures FROM kv_dsr_erasure_claim($1)`, [dsr], { commit: false })).rows[0].figures.pending_earnings).toBe(0);
    });

    it('a wage payout awaiting the employer\'s top-up and an unpaid confirmed day count too; kv_dsr_erasure_block accepts the reason', async () => {
      const dsr = await newDsr(person, { status: 'in_progress', cooled: true });
      const block = await as('kv_relay', `SELECT kv_dsr_erasure_block($1, ARRAY['pending_earnings'], $2) AS told`, [dsr, tenantA], { commit: false });
      expect(block.code).toBeNull();
      const def = (await one(`SELECT pg_get_functiondef('kv_dsr_erasure_figures(uuid)'::regprocedure) d`)).d as string;
      for (const s of ['labour_wage_run_lines', `l.status = 'retrying'`, 'labour_wage_payouts', `'awaiting_topup'`, 'attendance_records', 'ar.wage_payout_id IS NULL',
                       'ambassador_payout_run_lines', 'ambassador_earnings', 'ae.payout_id IS NULL', 'coop_payout_runs', 'skipped_no_bank_account']) expect([s, def.includes(s)]).toEqual([s, true]);
    });
  });

  // ── H-9 · credit_score_consents ─────────────────────────────────────────────────────────────────────────────────────────────
  describe('H-9 · credit_score_consents (G2-F2)', () => {
    it('RLS + FORCE: kv_app reads its own session person\'s consent, another person\'s (any tenant) → 0 rows; no app role may write; expires_at is required', async () => {
      const id = randomUUID();
      await admin.query(`INSERT INTO credit_score_consents (id, user_id, partner_id, purpose_ref, expires_at) VALUES ($1,$2,$3,$4, now() + interval '30 days')`,
        [id, person, partnerId, randomUUID()]);
      try {
        expect(await one(`SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE oid='credit_score_consents'::regclass`)).toEqual({ relrowsecurity: true, relforcerowsecurity: true });
        const read = async (o: { tenant?: string; user?: string }) => (await as('kv_app', `SELECT id FROM credit_score_consents WHERE id=$1`, [id], { ...o, commit: false })).rows.length;
        expect(await read({ tenant: tenantB, user: other })).toBe(0);         // the cross-tenant / cross-person read
        expect(await read({ tenant: tenantA })).toBe(0);                       // even the person's own tenant, without the person
        expect(await read({ tenant: tenantA, user: person })).toBe(1);
        expect((await as('kv_admin', `SELECT id FROM credit_score_consents WHERE id=$1`, [id], { commit: false })).rows.length).toBe(0);
        expect((await as('kv_relay', `SELECT id FROM credit_score_consents WHERE id=$1`, [id], { commit: false })).rows.length).toBe(1);   // BYPASSRLS, read only
        // writes: the forged consent of G2-F2, as kv_app (any tenant) and kv_relay → 42501
        const forge = `INSERT INTO credit_score_consents (user_id, partner_id, purpose_ref, expires_at) VALUES ($1,$2,$3, now() + interval '1 day')`;
        expect((await as('kv_app', forge, [person, partnerId, randomUUID()], { tenant: tenantA, user: person, commit: false })).code).toBe('42501');
        expect((await as('kv_relay', forge, [person, partnerId, randomUUID()], { commit: false })).code).toBe('42501');
        expect((await as('kv_relay', `UPDATE credit_score_consents SET expires_at = now() + interval '10 years' WHERE id=$1`, [id], { commit: false })).code).toBe('42501');
        expect((await as('kv_relay', `DELETE FROM credit_score_consents WHERE id=$1`, [id], { commit: false })).code).toBe('42501');
        expect((await as('kv_app', `UPDATE credit_score_consents SET expires_at = NULL WHERE id=$1`, [id], { tenant: tenantA, user: person, commit: false })).code).toBe('42501');
        expect((await as('kv_admin', `TRUNCATE credit_score_consents`, [], { commit: false })).code).toBe('42501');
        // the owner: a new or changed consent carries an end date
        const nul = await as(null, `INSERT INTO credit_score_consents (user_id, partner_id, purpose_ref) VALUES ($1,$2,$3)`, [person, partnerId, randomUUID()], { commit: false });
        expect([nul.code, /CONSENT_EXPIRY_REQUIRED/.test(nul.message ?? '')]).toEqual(['23514', true]);
        const clear = await as(null, `UPDATE credit_score_consents SET expires_at = NULL WHERE id=$1`, [id], { commit: false });
        expect([clear.code, /CONSENT_EXPIRY_REQUIRED/.test(clear.message ?? '')]).toEqual(['23514', true]);
        expect((await as(null, `UPDATE credit_score_consents SET expires_at = now() - interval '1 second' WHERE id=$1`, [id], { commit: false })).code).toBeNull();
      } finally { await admin.query(`DELETE FROM credit_score_consents WHERE id=$1`, [id]); }
    });

    it('the partner oracle still reads the table as its owner (partner_owns_application is a definer; no app role gained a grant)', async () => {
      const r = await one(`SELECT p.prosecdef d, pg_get_userbyid(p.proowner) = current_user o, p.proconfig::text c FROM pg_proc p WHERE p.proname = 'partner_owns_application'`);
      expect(r).toEqual({ d: true, o: true, c: '{"search_path=public, pg_temp"}' });
      const def = (await one(`SELECT pg_get_functiondef('partner_owns_application(uuid)'::regprocedure) d`)).d as string;
      expect(def).toContain('credit_score_consents');
      expect((await one(`SELECT has_table_privilege('kv_partner', 'credit_score_consents', 'SELECT') v`)).v).toBe(false);
    });
  });

  // ── H-10 · leftover grants ──────────────────────────────────────────────────────────────────────────────────────────────────
  describe('H-10 · leftover grants', () => {
    it('the grant table after 0261: what had no writer is gone; what the code needs is kept, narrowest', async () => {
      const t = async (role: string, rel: string, priv: string) => (await one(`SELECT has_table_privilege($1, $2, $3) v`, [role, rel, priv])).v as boolean;
      const anyCol = async (role: string, rel: string, priv: string) => (await one(`SELECT has_any_column_privilege($1, $2, $3) v`, [role, rel, priv])).v as boolean;
      // kv_admin · bank_accounts: SELECT only
      expect(await t('kv_admin', 'bank_accounts', 'SELECT')).toBe(true);
      for (const p of ['INSERT', 'UPDATE', 'REFERENCES']) expect([p, await anyCol('kv_admin', 'bank_accounts', p)]).toEqual([p, false]);
      for (const p of ['DELETE', 'TRUNCATE', 'TRIGGER']) expect([p, await t('kv_admin', 'bank_accounts', p)]).toEqual([p, false]);
      // kv_admin · payout_batches: the UPDATE admin-api makes — kept; DELETE / REFERENCES / TRIGGER / TRUNCATE gone
      // (HARDEN-2, 0268: that UPDATE is now column-level; FOLLOW-13, 0270 / F12-2: exactly the preflight record — approve / return had no
      // writer after FOLLOW-12 and are revoked; harden2-payout-gate pins the columns)
      expect([await t('kv_admin', 'payout_batches', 'SELECT'), await t('kv_admin', 'payout_batches', 'UPDATE'), await anyCol('kv_admin', 'payout_batches', 'UPDATE')]).toEqual([true, false, true]);
      const adminCols = (await one(`SELECT COALESCE(string_agg(a.attname, ',' ORDER BY a.attname), '') c FROM pg_attribute a
        WHERE a.attrelid = 'payout_batches'::regclass AND a.attnum > 0 AND NOT a.attisdropped AND has_column_privilege('kv_admin', 'payout_batches', a.attname, 'UPDATE')`)).c;
      expect(adminCols).toBe('preflight,preflight_at,updated_at');
      for (const p of ['DELETE', 'TRUNCATE', 'TRIGGER']) expect([p, await t('kv_admin', 'payout_batches', p)]).toEqual([p, false]);
      expect(await anyCol('kv_admin', 'payout_batches', 'REFERENCES')).toBe(false);
      // kv_wallet · payout_batches: no writer
      expect([await anyCol('kv_wallet', 'payout_batches', 'INSERT'), await anyCol('kv_wallet', 'payout_batches', 'UPDATE')]).toEqual([false, false]);
      // kv_relay · scheme_applications / scheme_application_events (+ partitions): read only
      const parts = (await admin.query(`SELECT c.relname r FROM pg_inherits i JOIN pg_class c ON c.oid = i.inhrelid
                                         WHERE i.inhparent IN ('scheme_application_events'::regclass, 'ai_inferences'::regclass)`)).rows.map((x) => x.r as string);
      expect(parts.length).toBeGreaterThan(2);
      for (const rel of ['scheme_applications', 'scheme_application_events', ...parts.filter((p) => p.startsWith('scheme_application_events'))]) {
        expect([rel, await anyCol('kv_relay', rel, 'INSERT'), await anyCol('kv_relay', rel, 'UPDATE'), await t('kv_relay', rel, 'DELETE')]).toEqual([rel, false, false, false]);
      }
      // kv_relay · ai_inferences (+ partitions): INSERT of the ai-services columns only (apps/ai-services InferenceLogger); no UPDATE / DELETE
      const cols = async (role: string, rel: string, priv: string) => (await one(
        `SELECT COALESCE(string_agg(a.attname, ',' ORDER BY a.attname), '') c FROM pg_attribute a WHERE a.attrelid = $2::regclass AND a.attnum > 0 AND NOT a.attisdropped
            AND has_column_privilege($1, $2, a.attname, $3)`, [role, rel, priv])).c as string;
      for (const rel of ['ai_inferences', ...parts.filter((p) => p.startsWith('ai_inferences'))]) {
        expect([rel, await cols('kv_relay', rel, 'INSERT')]).toEqual([rel, 'confidence,created_at,input_ref,model_id,output,subject_id,subject_type,tenant_id,was_overridden']);
        expect([rel, await anyCol('kv_relay', rel, 'UPDATE'), await t('kv_relay', rel, 'DELETE')]).toEqual([rel, false, false]);
      }
      // kv_relay · promotions: UPDATE (updated_at) only — the FOR UPDATE SKIP LOCKED claim of the two cadence jobs; no INSERT / DELETE
      expect(await cols('kv_relay', 'promotions', 'UPDATE')).toBe('updated_at');
      expect([await anyCol('kv_relay', 'promotions', 'INSERT'), await t('kv_relay', 'promotions', 'DELETE')]).toEqual([false, false]);
      // the claim still runs as kv_relay (FOR UPDATE needs UPDATE on one column); a write of a real column does not
      expect((await as('kv_relay', `SELECT id FROM promotions WHERE is_active AND false FOR UPDATE SKIP LOCKED`, [], { commit: false })).code).toBeNull();
      expect((await as('kv_relay', `UPDATE promotions SET is_active = false WHERE false`, [], { commit: false })).code).toBe('42501');
    });
  });
});
