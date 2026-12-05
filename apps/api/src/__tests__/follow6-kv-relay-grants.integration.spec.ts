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
// What it does NOT run, each listed rather than hidden: transaction control (no table), a session SET, and M-1's statement, pinned
// `it.skip` below: STOPPED for the founder.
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
    // M-1 — STOPPED for the founder (FOLLOW-6 M-1). The statement is refused today (kv_relay holds nothing on subscription_plan_changes,
    // 0126:137). Unskipping this is the founder's decision, together with a grant: see apps/worker/src/__tests__/follow6-pending-plan-change
    // .kv-relay.spec.ts for his two questions (the backlog, and past over-charges).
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

  // FOLLOW-7 STOP items: callee statements REFUSED as kv_relay, STOPPED for the founder (nothing granted). Each is pinned here with its
  // reason, expecting the state a grant (or a code change) would bring; the per-file case above asserts each is STILL refused today.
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
    expect(tally.refused).toBe(1);                   // N-3, the notifications retention DELETE
    expect(tally.stopped).toBe(1);                   // M-1, pending-plan-change.job.ts — pinned it.skip above
    expect(tally.notExplainable).toBe(2);            // the worker's SET statement_timeout, and CALL ensure_partitions()
    expect(tally.executes).toBe(1);                  // … whose EXECUTE privilege is checked instead
    expect(tally.handoff).toBe(24);
    // FOLLOW-7 H-1: every callee function reachable from a hand-off was visited, and its statements EXPLAINed as kv_relay
    expect(tally.calleeNodes).toBe(Object.keys(CALLEES).length);
    expect(tally.calleeExplained).toBeGreaterThanOrEqual(55);   // 55 of the 58 callee statements at FOLLOW-8 (54 at FOLLOW-7 + S-1's replacement); the other 3 are STOPPED
    expect(tally.unfollowed).toBe(1);                           // the outbox dispatcher's registered handlers (HOTFIX-2's gate)
    expect(tally.calleeRefused).toBe(0);
    expect(tally.calleeStopped).toBe(3);                        // FOLLOW-7 S-2..S-4, STOPPED for the founder (callees.js); S-1 resolved in code by FOLLOW-8
  });
});
