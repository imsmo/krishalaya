// src/__tests__/follow6-kv-relay-grants.integration.spec.ts · PC-56 FOLLOW-6 N-5 — CAN THE kv_relay JOBS RUN THEIR OWN STATEMENTS?
//
// kv_relay is BYPASSRLS, but it is not granted everything: its privileges are per table and per column (0079 revoked ALL on 62 tables,
// later jobs read some of them with no re-grant). A refused statement raises 42501, the runner catches it, and the act silently never
// happens. FOLLOW-6 found the moderation notice executor and the live-class reminders dead that way in production, and two more refused
// (M-1 plan changes, N-3 notification retention).
//
// THE GATE: on the database the harness builds from the real chain, this LOGS IN AS kv_relay and, for every statement each kv_relay job
// runs (test/kv-relay/statements.js — kept complete by follow6-kv-relay-registry.spec.ts), PREPAREs it and EXPLAINs it with NULL
// parameters inside a READ ONLY transaction. Privileges (tables, columns, functions) are checked when the executor starts, which EXPLAIN
// does without running anything — so no data is needed and nothing is written. A missing grant is a red test naming the file and the
// statement. It went red on HEAD f7221985 (before 0265) for N-1's and N-2's statements (FOLLOW-6 build notes, logs/n5-head.log).
//
// What it does NOT run, each listed rather than hidden: transaction control (no table) and a session SET. (M-1's statement, pinned
// `it.skip` here from FOLLOW-6 to FOLLOW-10a as STOPPED for the founder, is EXPLAINed now: see the FOLLOW-10b note below.)
//
// PC-56 FOLLOW-7 H-1 · THE GATE SEES THROUGH THE HAND-OFFS. The 24 TxContext hand-offs were skipped at FOLLOW-6: their statements are
// written in the callee (a repository, a service, a callback), but they run on the job's kv_relay client all the same. Each hand-off
// now names, in `follows`, where its executor starts (test/kv-relay/callees.js, kept exact by the registry spec through
// test/kv-relay/follow.js), and the gate EXPLAINs, as kv_relay, every statement of every callee reachable from it — the money callees
// (payout claim, payout batches, settlement lines, subscriptions, saas invoices) included, read-only like everything here. A refused
// callee statement fails naming the callee's file:line AND the hand-off that reaches it. The one hand-off the walk cannot follow (the
// outbox dispatcher's registered handlers, chosen at run time) is proven by the HOTFIX-2 relay-handlers-as-kv-relay gate instead.
import { createRequire } from 'node:module';
import { Pool, PoolClient } from 'pg';

const load = createRequire(__filename);
type Found = { src: string; line: number; sqls: string[] | null; adapter: boolean };
type Entry = string | { src: string; sql?: string[]; types?: string[][]; handoff?: string; notExplainable?: string; executes?: string; stopped?: string; note?: string; refused?: Array<{ sql: string; why: string }> };
const REGISTRY = load('../../test/kv-relay/statements.js') as Record<string, Entry[]>;
const { extractAll } = load('../../test/kv-relay/extract.js') as { extractAll: () => Record<string, Found[]> };
type Callee = { statements: Entry[]; calls: Array<string | { call: string; why: string }> };
const CALLEES = load('../../test/kv-relay/callees.js') as Record<string, Callee>;
const { followHandoffs, reachable } = load('../../test/kv-relay/follow.js') as {
  followHandoffs: (f: Record<string, Found[]>) => { graph: Record<string, { file: string; statements: Found[] }> };
  reachable: (g: Record<string, unknown>, root: string) => string[];
};

const APP_URL = process.env.DATABASE_URL;
const ADMIN_URL = process.env.DATABASE_ADMIN_URL;
const run = APP_URL && ADMIN_URL ? describe : describe.skip;

/** Transaction control and savepoints touch no table: nothing for a grant to refuse. */
const TX_CONTROL = /^['`"]?\s*(BEGIN|COMMIT|ROLLBACK|SAVEPOINT|RELEASE)\b/i;

type Outcome = { ok: true } | { ok: false; code: string; message: string };

run('PC-56 FOLLOW-6 N-5 · every kv_relay job statement is EXPLAINable as kv_relay (integration, kv_relay login)', () => {
  let admin: Pool; let relay: Pool;
  const found = extractAll();
  const tally = { explained: 0, txControl: 0, handoff: 0, notExplainable: 0, executes: 0, refused: 0, stopped: 0,
    // FOLLOW-7 H-1: the callees of the hand-offs (each callee statement counted once, however many hand-offs reach it)
    calleeNodes: 0, calleeExplained: 0, calleeTxControl: 0, calleeRefused: 0, calleeStopped: 0, unfollowed: 0 };
  const { graph } = followHandoffs(found);
  /** Callee statements already EXPLAINed (several hand-offs reach the notification spine): '<node>#<i>' → failure lines. */
  const calleeDone = new Map<string, string[]>();
  const nodesSeen = new Set<string>(); const unfollowedSeen = new Set<string>();

  /** PREPARE + EXPLAIN EXECUTE with NULLs, as kv_relay, in a READ ONLY transaction that is always rolled back. */
  async function explain(c: PoolClient, sql: string, types?: string[]): Promise<Outcome> {
    await c.query('BEGIN READ ONLY');
    try {
      await c.query(`SET LOCAL statement_timeout = '10s'`);
      await c.query(`PREPARE f6_gate${types && types.length ? `(${types.join(', ')})` : ''} AS ${sql}`);
      const n = (await c.query(`SELECT cardinality(parameter_types) AS n FROM pg_prepared_statements WHERE name = 'f6_gate'`)).rows[0].n as number;
      await c.query(`EXPLAIN EXECUTE f6_gate${n > 0 ? `(${Array.from({ length: n }, () => 'NULL').join(', ')})` : ''}`);
      return { ok: true };
    } catch (e: any) {
      return { ok: false, code: String(e?.code ?? '?'), message: String(e?.message ?? e) };
    } finally {
      await c.query('ROLLBACK').catch(() => undefined);
      await c.query('DEALLOCATE ALL').catch(() => undefined);
    }
  }

  beforeAll(async () => {
    admin = new Pool({ connectionString: ADMIN_URL });
    // LOGS IN as kv_relay (production's role for the runner, the relay and the worker; locally its password is 'dev', as notify1b sets it)
    let relayUrl = process.env.RELAY_TEST_DATABASE_URL;
    if (!relayUrl) {
      await admin.query(`ALTER ROLE kv_relay WITH LOGIN PASSWORD 'dev'`);
      const u = new URL(APP_URL as string); u.username = 'kv_relay'; u.password = 'dev'; relayUrl = u.toString();
    }
    relay = new Pool({ connectionString: relayUrl, max: 1, application_name: 'follow6-kv-relay-gate' });
  });
  afterAll(async () => { await relay?.end(); await admin?.end(); });

  it('the gate runs as kv_relay (BYPASSRLS, not a superuser), so a refusal here is a refusal in production', async () => {
    const r = (await relay.query(`SELECT current_user AS u, r.rolbypassrls AS b, r.rolsuper AS s FROM pg_roles r WHERE r.rolname = current_user`)).rows[0];
    expect(r).toEqual({ u: 'kv_relay', b: true, s: false });
  });

  for (const [file, entries] of Object.entries(REGISTRY)) {
    const stopped = entries.filter((e): e is Exclude<Entry, string> => typeof e !== 'string' && !!e.stopped);
    // PC-56 FOLLOW-10b P-1 · M-1 IS UN-SKIPPED. Until FOLLOW-10b the plan-change UPDATE was a `stopped` entry, pinned here `it.skip` and
    // asserted still 42501 (kv_relay held nothing on subscription_plan_changes, 0126:137). The founder's instruction (2026-12-06) is to
    // build it DARK: 0267 grants exactly SELECT (tenant_id, subscription_id, applied_at, direction) and UPDATE (applied_at), and the job
    // reads `plan_downgrade_apply` (seeded OFF) before any other statement. So the stop marker was replaced by the plain statement in
    // statements.js, and the per-file case below EXPLAINs it as kv_relay like any other; what the pin guarded (nothing granted beyond
    // need) is now the FOLLOW-10b privilege case further down. HOW a backlog applies, and credits for past over-charges, stay the
    // founder's (db/scripts/report-pending-plan-changes.js is the read-only pre-check). This loop now generates nothing; kept, so a
    // future STOP entry is pinned the same way.
    for (const e of stopped) {
      it.skip(`${file} · ${e.stopped} · ${e.src.slice(0, 60)}`, async () => {
        const c = await relay.connect();
        try { expect(await explain(c, e.src.replace(/^`|`$/g, ''))).toEqual({ ok: true }); } finally { c.release(); }
      });
    }

    it(`${file}: every statement it runs is EXPLAINable as kv_relay`, async () => {
      const c = await relay.connect();
      const failures: string[] = [];
      try {
        for (let i = 0; i < entries.length; i++) {
          const e = entries[i];
          const src = typeof e === 'string' ? e : e.src;
          const at = `${file}:${found[file]?.[i]?.line ?? '?'}`;
          if (typeof e !== 'string' && e.stopped) { tally.stopped += 1; continue; }
          if (typeof e !== 'string' && e.handoff) {
            tally.handoff += 1;
            const root = (e as { follows?: string }).follows;
            if (!root || !CALLEES[root]) { failures.push(`${at}: hand-off with no \`follows\` into callees.js`); continue; }
            for (const k of reachable(CALLEES, root)) {
              if (!nodesSeen.has(k)) { nodesSeen.add(k); tally.calleeNodes += 1; }
              for (const call of CALLEES[k].calls) if (typeof call !== 'string' && !unfollowedSeen.has(`${k}|${call.call}`)) { unfollowedSeen.add(`${k}|${call.call}`); tally.unfollowed += 1; }
              const stmts = CALLEES[k].statements;
              for (let j = 0; j < stmts.length; j++) {
                const id = `${k}#${j}`;
                if (!calleeDone.has(id)) calleeDone.set(id, await explainCallee(c, k, j, stmts[j]));
                for (const f of calleeDone.get(id) as string[]) failures.push(`${f} (via the hand-off at ${at})`);
              }
            }
            continue;
          }
          if (typeof e !== 'string' && e.notExplainable) {
            tally.notExplainable += 1;
            if (e.executes) {
              const ok = (await c.query(`SELECT count(*) > 0 AND bool_and(has_function_privilege(p.oid, 'EXECUTE')) AS ok FROM pg_proc p
                                          WHERE p.proname = $1 AND p.pronamespace = 'public'::regnamespace`, [e.executes])).rows[0].ok;
              if (ok) tally.executes += 1; else failures.push(`${at}: kv_relay cannot EXECUTE ${e.executes} (${src.slice(0, 60)})`);
            }
            continue;
          }
          const sqls = typeof e === 'string' || !e.sql ? found[file]?.[i]?.sqls ?? [] : e.sql;
          if (sqls.length === 0) { failures.push(`${at}: no SQL to EXPLAIN for ${src.slice(0, 80)}`); continue; }
          if (sqls.every((s) => TX_CONTROL.test(s))) { tally.txControl += 1; continue; }
          for (let v = 0; v < sqls.length; v++) {
            const out = await explain(c, sqls[v], typeof e === 'string' ? undefined : e.types?.[v]);
            if (out.ok) tally.explained += 1;
            else failures.push(`${at} [${out.code}] ${out.message} — ${sqls[v].slice(0, 100)}`);
          }
          for (const r of (typeof e === 'string' ? [] : e.refused ?? [])) {
            // a KNOWN refusal is asserted refused: granting it (or the table vanishing) must change the registry, by review
            const out = await explain(c, r.sql);
            if (!out.ok && out.code === '42501') tally.refused += 1;
            else failures.push(`${at}: listed as a known refusal (${r.why.split(':')[0]}) but ${out.ok ? 'it is no longer refused' : `it fails otherwise [${out.code}] ${out.message}`}`);
          }
        }
      } finally { c.release(); }
      expect(failures).toEqual([]);
    });
  }

  // PC-56 FOLLOW-8 B-1 · S-1 IS UN-SKIPPED BECAUSE THE STATEMENT CHANGED, NOT BECAUSE A GRANT WIDENED. The broadcast schedule job's write
  // was BroadcastRepository.updateState, which SETs columns kv_relay is not granted (FOLLOW-7 S-1, pinned it.skip and asserted still
  // 42501 here). The job now writes through BroadcastRepository.updateScheduleState — status, queued_at, failed_at, failure_reason,
  // updated_at only — which the per-file case above EXPLAINs as kv_relay like any other callee statement. S-1's "still refused" pin goes
  // away only with the statement it pinned. What it guarded (no grant slipping in) is kept by this case: kv_relay's UPDATE on
  // tenant_broadcasts is still exactly 0179's seven columns, so the old full-row write would still be refused.
  it('FOLLOW-8 · S-1 was resolved in code: kv_relay still holds UPDATE on exactly 0179\'s seven tenant_broadcasts columns, and nothing table-wide', async () => {
    const r = (await relay.query(
      `SELECT has_table_privilege('tenant_broadcasts', 'UPDATE') AS whole,
              (SELECT array_agg(a.attname::text ORDER BY a.attname) FROM pg_attribute a
                WHERE a.attrelid = 'tenant_broadcasts'::regclass AND a.attnum > 0 AND NOT a.attisdropped
                  AND has_column_privilege('tenant_broadcasts', a.attnum, 'UPDATE')) AS cols`)).rows[0];
    expect(r).toEqual({ whole: false, cols: ['failed_at', 'failure_reason', 'fanned_out_at', 'queued_at', 'status', 'updated_at', 'updated_by'] });
  });

  // PC-56 FOLLOW-10b P-1..P-3 · WHAT 0267 GRANTED, EXACTLY — the guard the M-1, S-2 and S-3 "still refused" pins used to be. kv_relay's
  // privileges on the three tables are the columns the three jobs' statements read and the one column the plan-change UPDATE sets; no
  // table-wide grant; kv_app's privileges on subscription_plan_changes are 0126's, unchanged; and the three flags are seeded OFF.
  it('FOLLOW-10b · kv_relay holds exactly 0267\'s columns on subscription_plan_changes, product_batches and equipment_bookings; the three flags are OFF', async () => {
    const cols = async (table: string, priv: string) => (await relay.query(
      `SELECT has_table_privilege($1::text, $2::text) AS whole,
              (SELECT array_agg(a.attname::text ORDER BY a.attname) FROM pg_attribute a
                WHERE a.attrelid = $1::text::regclass AND a.attnum > 0 AND NOT a.attisdropped AND has_column_privilege($1::text, a.attnum, $2::text)) AS cols`,
      [table, priv])).rows[0];
    expect(await cols('subscription_plan_changes', 'SELECT')).toEqual({ whole: false, cols: ['applied_at', 'direction', 'subscription_id', 'tenant_id'] });
    expect(await cols('subscription_plan_changes', 'UPDATE')).toEqual({ whole: false, cols: ['applied_at'] });
    expect(await cols('subscription_plan_changes', 'INSERT')).toEqual({ whole: false, cols: null });
    expect(await cols('product_batches', 'SELECT')).toEqual({ whole: false, cols: ['deleted_at', 'expiry_date', 'id', 'is_recalled', 'product_id', 'qty_remaining', 'tenant_id'] });
    expect(await cols('equipment_bookings', 'SELECT')).toEqual({ whole: false, cols: ['deleted_at', 'id', 'scheduled_at', 'status', 'tenant_id'] });
    for (const t of ['product_batches', 'equipment_bookings']) for (const p of ['UPDATE', 'INSERT']) expect([t, p, await cols(t, p)]).toEqual([t, p, { whole: false, cols: null }]);
    const del = (await relay.query(`SELECT bool_or(has_table_privilege(t, 'DELETE')) AS d FROM unnest($1::text[]) t`, [['subscription_plan_changes', 'product_batches', 'equipment_bookings']])).rows[0].d;
    expect(del).toBe(false);
    const app = (await admin.query(`SELECT array_agg(p ORDER BY p) AS p FROM unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE']) p WHERE has_table_privilege('kv_app', 'subscription_plan_changes', p)`)).rows[0].p;
    expect(app).toEqual(['INSERT', 'SELECT', 'UPDATE']);
    const flags = (await admin.query(`SELECT key, is_enabled FROM feature_flags WHERE key = ANY($1::text[]) AND deleted_at IS NULL ORDER BY key`,
      [['plan_downgrade_apply', 'batch_expiry_alerts', 'equipment_booking_timeout']])).rows;
    expect(flags).toEqual([{ key: 'batch_expiry_alerts', is_enabled: false }, { key: 'equipment_booking_timeout', is_enabled: false }, { key: 'plan_downgrade_apply', is_enabled: false }]);
  });

  // PC-56 FOLLOW-11 R-1 · WHAT 0269 GRANTED, EXACTLY — the guard S-4's "still refused" pin used to be. kv_relay may READ five columns of
  // user_memberships (the lapse claim's select list and WHERE) and nothing else: no table-wide grant, no UPDATE (each move is kv_app's), no
  // INSERT, no DELETE. This supersedes 0195's deliberate "kv_relay stays off user_memberships" with the narrowest grant the job needs.
  // R-2 needs no grant (the drop is the owner's) and kv_relay holds no DELETE on notifications; R-3 none (kv_relay may not write
  // settlement_cycles, 0248). The three flags this wave reads are OFF.
  it('FOLLOW-11 · kv_relay holds exactly 0269\'s five SELECT columns on user_memberships, no DELETE on notifications, no write on settlement_cycles; the flags are OFF', async () => {
    const cols = async (table: string, priv: string) => (await relay.query(
      `SELECT has_table_privilege($1::text, $2::text) AS whole,
              (SELECT array_agg(a.attname::text ORDER BY a.attname) FROM pg_attribute a
                WHERE a.attrelid = $1::text::regclass AND a.attnum > 0 AND NOT a.attisdropped AND has_column_privilege($1::text, a.attnum, $2::text)) AS cols`,
      [table, priv])).rows[0];
    expect(await cols('user_memberships', 'SELECT')).toEqual({ whole: false, cols: ['current_period_end', 'deleted_at', 'id', 'status', 'tenant_id'] });
    for (const p of ['UPDATE', 'INSERT']) expect([p, await cols('user_memberships', p)]).toEqual([p, { whole: false, cols: null }]);
    for (const p of ['UPDATE', 'INSERT']) expect([p, await cols('settlement_cycles', p)]).toEqual([p, { whole: false, cols: null }]);
    const del = (await relay.query(`SELECT has_table_privilege('user_memberships', 'DELETE') AS m, has_table_privilege('notifications', 'DELETE') AS n`)).rows[0];
    expect(del).toEqual({ m: false, n: false });
    const flags = (await admin.query(`SELECT key, is_enabled FROM feature_flags WHERE key = ANY($1::text[]) AND deleted_at IS NULL ORDER BY key`,
      [['membership_auto_lapse', 'notification_retention', 'settlement_cycles']])).rows;
    expect(flags).toEqual([{ key: 'membership_auto_lapse', is_enabled: false }, { key: 'notification_retention', is_enabled: false }, { key: 'settlement_cycles', is_enabled: false }]);
  });

  // FOLLOW-7 STOP items: callee statements REFUSED as kv_relay, STOPPED for the founder (nothing granted). Each is pinned here with its
  // reason, expecting the state a grant (or a code change) would bring; the per-file case above asserts each is STILL refused today.
  // PC-56 FOLLOW-10b: S-2 and S-3 are UN-SKIPPED (0267's grants; each claim's FOR UPDATE dropped) — their statements are EXPLAINed as
  // kv_relay by the per-file case. PC-56 FOLLOW-11 R-1: S-4 is UN-SKIPPED too (0269's grant; the claim is findDueForLapse, no lock), so
  // no STOP item is left and this loop pins nothing — kept so a future STOP entry in callees.js is pinned here the same way.
  for (const [key, node] of Object.entries(CALLEES)) {
    node.statements.forEach((e, j) => {
      if (typeof e === 'string' || !e.stopped) return;
      it.skip(`${key} · ${e.stopped.slice(0, 160)}`, async () => {
        const c = await relay.connect();
        try { for (const q of graph[key].statements[j].sqls ?? []) expect(await explain(c, q)).toEqual({ ok: true }); } finally { c.release(); }
      });
    });
  }

  /** One callee statement, as kv_relay: [] when it is EXPLAINable (or is a KNOWN refusal still refused), else the failure lines. */
  async function explainCallee(c: PoolClient, key: string, j: number, e: Entry): Promise<string[]> {
    const at = `${graph[key]?.file ?? key.split('#')[0]}:${graph[key]?.statements[j]?.line ?? '?'}`;
    const obj = typeof e === 'string' ? null : e;
    const sqls = obj?.sql ?? graph[key]?.statements[j]?.sqls ?? [];
    if (sqls.length === 0) return [`${at}: no SQL to EXPLAIN for ${(obj?.src ?? String(e)).slice(0, 80)}`];
    if (obj?.stopped) {
      // a STOP item (pinned it.skip below): asserted STILL refused, so a grant — or the statement changing — must revisit the entry
      const out: string[] = [];
      for (const q of sqls) {
        const r = await explain(c, q, undefined);
        if (r.ok || r.code !== '42501') out.push(`${at}: STOPPED as refused (${obj.stopped.split(':')[0]}) but ${r.ok ? 'it is no longer refused' : `it fails otherwise [${r.code}] ${r.message}`}`);
      }
      if (out.length === 0) tally.calleeStopped += 1;
      return out;
    }
    if (sqls.every((q) => TX_CONTROL.test(q))) { tally.calleeTxControl += 1; return []; }
    const out: string[] = [];
    for (let v = 0; v < sqls.length; v++) {
      const r = await explain(c, sqls[v], obj?.types?.[v]);
      if (r.ok) tally.calleeExplained += 1;
      else out.push(`${at} [${r.code}] ${r.message} — ${sqls[v].replace(/\s+/g, ' ').slice(0, 100)}`);
    }
    for (const rf of obj?.refused ?? []) {
      const r = await explain(c, rf.sql);
      if (!r.ok && r.code === '42501') tally.calleeRefused += 1;
      else out.push(`${at}: listed as a known refusal (${rf.why.split(':')[0]}) but ${r.ok ? 'it is no longer refused' : `it fails otherwise [${r.code}] ${r.message}`}`);
    }
    return out;
  }

  it('the tally: the gate EXPLAINed what the registry holds, and every exclusion is one of the named kinds', () => {
    // runs after the per-file cases (jest runs a describe's tests in order)
    // eslint-disable-next-line no-console
    console.log(`[N-5] kv_relay gate: ${JSON.stringify(tally)}`);
    expect(tally.explained).toBeGreaterThanOrEqual(150);   // 153 SQL shapes at FOLLOW-6 (the rest of the 268 are BEGIN/COMMIT/ROLLBACK)
    expect(tally.refused).toBe(0);                   // FOLLOW-11 R-2: N-3's notifications DELETE left the worker job (partition drops) — was 1
    expect(tally.stopped).toBe(0);                   // FOLLOW-10b: M-1 is EXPLAINed now (0267, dark behind plan_downgrade_apply) — was 1
    expect(tally.notExplainable).toBe(2);            // the worker's SET statement_timeout, and CALL ensure_partitions()
    expect(tally.executes).toBe(1);                  // … whose EXECUTE privilege is checked instead
    expect(tally.handoff).toBe(27);   // FOLLOW-19 R-2: + payout-reconciliation.job.ts → findStaleProcessing (26 → 27)                  // FOLLOW-17b E-1: + payout-batch-expiry.job.ts → findDueForExpiry (24 → 25); FOLLOW-18 D-1: + payout-batch-stall-release.job.ts → findStalledForRelease (25 → 26)
    // FOLLOW-7 H-1: every callee function reachable from a hand-off was visited, and its statements EXPLAINed as kv_relay
    expect(tally.calleeNodes).toBe(Object.keys(CALLEES).length);
    expect(tally.calleeExplained).toBeGreaterThanOrEqual(61);   // 61 at FOLLOW-19 (+ findStaleProcessing, no grant: kv_relay reads payouts)   // 60 at FOLLOW-18 (+ findStalledForRelease, no grant: kv_relay reads payout_batches and payouts); all 58 at FOLLOW-11 (57 at FOLLOW-10b + S-4's claim, findDueForLapse, granted by 0269); 59 at FOLLOW-17b (+ findDueForExpiry, no grant: kv_relay reads payout_batches)
    expect(tally.unfollowed).toBe(1);                           // the outbox dispatcher's registered handlers (HOTFIX-2's gate)
    expect(tally.calleeRefused).toBe(0);
    expect(tally.calleeStopped).toBe(0);                        // none: S-1 resolved in code by FOLLOW-8, S-2 and S-3 by FOLLOW-10b (0267), S-4 by FOLLOW-11 (0269)
  });
});
