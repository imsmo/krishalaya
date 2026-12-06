// src/__tests__/follow6-kv-relay-registry.spec.ts · PC-56 FOLLOW-6 N-5 — the kv_relay statement registry is COMPLETE (static, no DB).
//
// The N-5 gate (follow6-kv-relay-grants.integration.spec.ts) EXPLAINs, as kv_relay, every statement in test/kv-relay/statements.js. That
// is only worth something if the registry cannot fall behind the code. This spec runs the tenant-guard rule — the same detection that
// counts these files on the allow-list — over every file whose allow-list entry says kv_relay, and requires the registry to list
// EXACTLY the statements found, in source order. A job that gains a statement, loses one or changes one fails here, before review.
//
// PC-56 FOLLOW-7 H-1: the 24 TxContext hand-offs are followed INTO their callees (test/kv-relay/follow.js) and the callees' statements
// registered (test/kv-relay/callees.js). The last block below requires that registry to be exactly the graph the source gives, and
// every hand-off to reach callee statements, or to name — with a reason — why it cannot be followed.
import { createRequire } from 'node:module';

const load = createRequire(__filename);
type Found = { src: string; line: number; sqls: string[] | null; adapter: boolean };
type Entry = string | { src: string; sql?: string[]; types?: string[][]; handoff?: string; notExplainable?: string; executes?: string; stopped?: string; note?: string; refused?: Array<{ sql: string; why: string }> };
const { extractAll, kvRelayFiles } = load('../../test/kv-relay/extract.js') as { extractAll: () => Record<string, Found[]>; kvRelayFiles: () => string[] };
const REGISTRY = load('../../test/kv-relay/statements.js') as Record<string, Entry[]>;
type Call = string | { call: string; line?: number; why: string };
type GraphNode = { file: string; statements: Found[]; calls: unknown[] };
type CalleeNode = { statements: Entry[]; calls: Call[] };
const { followHandoffs, reachable, edgesOf } = load('../../test/kv-relay/follow.js') as {
  followHandoffs: (f: Record<string, Found[]>) => { roots: Record<string, string | { why: string }>; graph: Record<string, GraphNode> };
  reachable: (g: Record<string, GraphNode>, root: string) => string[];
  edgesOf: (n: GraphNode) => Call[];
};
const CALLEES = load('../../test/kv-relay/callees.js') as Record<string, CalleeNode>;
const srcOf = (e: Entry) => (typeof e === 'string' ? e : e.src);

describe('PC-56 FOLLOW-6 N-5 · the kv_relay statement registry matches the job files', () => {
  const found = extractAll();

  it('covers exactly the files the allow-list says run on kv_relay (the jobs, the enumerators, the worker)', () => {
    expect(Object.keys(REGISTRY).sort()).toEqual(kvRelayFiles());
    expect(kvRelayFiles().length).toBeGreaterThanOrEqual(80);   // 82 at FOLLOW-6: a filter that matched nothing would pass vacuously
  });

  it('lists every statement of every file, in source order — none missing, none extra', () => {
    const problems: string[] = [];
    for (const [file, stmts] of Object.entries(found)) {
      const want = stmts.map((s) => s.src);
      const have = (REGISTRY[file] ?? []).map(srcOf);
      if (JSON.stringify(want) !== JSON.stringify(have)) {
        const missing = want.filter((s, i) => have[i] !== s).map((s) => `${file}:${stmts.find((x) => x.src === s)?.line} missing or moved: ${s.slice(0, 100)}`);
        const extra = have.filter((s) => !want.includes(s)).map((s) => `${file}: registry has a statement the file no longer runs: ${s.slice(0, 100)}`);
        problems.push(...missing, ...extra, ...(missing.length + extra.length === 0 ? [`${file}: order differs`] : []));
      }
    }
    expect(problems).toEqual([]);
    expect(Object.values(found).reduce((a, s) => a + s.length, 0)).toBeGreaterThanOrEqual(260);   // 268 at FOLLOW-6
  });

  it('every statement the source cannot spell out carries its SQL, its hand-off note or its reason', () => {
    const problems: string[] = [];
    for (const [file, stmts] of Object.entries(found)) {
      stmts.forEach((s, i) => {
        const e = REGISTRY[file]?.[i];
        if (e === undefined) return;   // reported above
        const obj = typeof e === 'string' ? null : e;
        if (s.adapter && !(obj?.handoff && obj.handoff.length >= 40)) problems.push(`${file}:${s.line} is a TxContext hand-off: name the callee in \`handoff\``);
        if (!s.adapter && !s.sqls && !(obj?.sql?.length || obj?.notExplainable || obj?.stopped)) problems.push(`${file}:${s.line} builds its SQL at run time: write its shapes in \`sql\``);
        if (obj?.sql && obj.types && obj.types.length !== obj.sql.length) problems.push(`${file}:${s.line}: one \`types\` row per \`sql\``);
        if (obj?.handoff && (obj.sql || obj.refused)) problems.push(`${file}:${s.line}: a hand-off carries no SQL of its own`);
      });
    }
    expect(problems).toEqual([]);
  });

  // PC-56 FOLLOW-10b P-1: M-1 is no longer STOPPED. 0267 grants kv_relay exactly what the plan-change UPDATE needs (SELECT on its four WHERE
  // columns, UPDATE (applied_at)), and the job reads `plan_downgrade_apply` (seeded OFF) before anything else — so the statement left the
  // STOP list and the gate EXPLAINs it as kv_relay like any other.
  // PC-56 FOLLOW-11 R-2: N-3 is resolved WITHOUT a grant — the worker job no longer tries the notifications row DELETE (notifications retire
  // by whole-partition drops in the owner-run archive script, behind `notification_retention`), so the registry names no refusal at all.
  it('nothing is refused and nothing is STOPPED any more (M-1 resolved by 0267, N-3 by FOLLOW-11 R-2) — and nothing is excused', () => {
    const stopped: string[] = []; const refused: string[] = [];
    for (const [file, entries] of Object.entries(REGISTRY)) {
      for (const e of entries) {
        if (typeof e === 'string') continue;
        if (e.stopped) stopped.push(`${file} ${e.stopped}`);
        for (const r of e.refused ?? []) refused.push(`${file} ${r.why.split(':')[0]}`);
      }
    }
    expect(stopped).toEqual([]);
    expect(refused).toEqual([]);
  });
});

describe('PC-56 FOLLOW-7 H-1 · every hand-off is followed into its callees, and their statements are registered', () => {
  const found = extractAll();
  const { roots, graph } = followHandoffs(found);
  const handoffs: Array<{ at: string; entry: Exclude<Entry, string> & { follows?: string } }> = [];
  for (const [file, stmts] of Object.entries(found)) {
    stmts.forEach((s, i) => { if (s.adapter) handoffs.push({ at: `${file}:${s.line}`, entry: REGISTRY[file]?.[i] as Exclude<Entry, string> & { follows?: string } }); });
  }

  // PC-56 FOLLOW-17b E-1: +1 — payout-batch-expiry.job.ts hands its kv_relay client to PayoutBatchRepository.findDueForExpiry (24 → 25)
  // PC-56 FOLLOW-18 D-1: +1 — payout-batch-stall-release.job.ts hands its kv_relay client to PayoutBatchRepository.findStalledForRelease (25 → 26)
  // PC-56 FOLLOW-19 R-2: +1 — payout-reconciliation.job.ts hands its kv_relay client to PayoutRepository.findStaleProcessing (26 → 27)
  it('there are 27 hand-offs, and each names in `follows` the function where its executor starts — as the source walk finds it', () => {
    expect(handoffs.length).toBe(27);
    const problems: string[] = [];
    for (const h of handoffs) {
      const root = roots[h.at];
      if (typeof root !== 'string') problems.push(`${h.at}: the walk could not start (${root?.why})`);
      else if (h.entry?.follows !== root) problems.push(`${h.at}: follows ${JSON.stringify(h.entry?.follows)} but the executor starts in ${root}`);
    }
    expect(problems).toEqual([]);
  });

  it('callees.js is exactly the graph: the same functions, each with the same statements in source order and the same calls', () => {
    const want = new Set<string>();
    for (const r of Object.values(roots)) if (typeof r === 'string') reachable(graph, r).forEach((k) => want.add(k));
    expect(Object.keys(CALLEES).sort()).toEqual([...want].sort());
    const problems: string[] = [];
    for (const k of want) {
      const node = graph[k]; const reg = CALLEES[k];
      if (!reg) continue;
      const a = node.statements.map((s) => s.src); const b = reg.statements.map(srcOf);
      if (JSON.stringify(a) !== JSON.stringify(b)) {
        a.forEach((s, i) => { if (b[i] !== s) problems.push(`${node.file}:${node.statements[i].line} (${k}) missing or moved: ${s.slice(0, 100)}`); });
        b.filter((s) => !a.includes(s)).forEach((s) => problems.push(`${k}: registry has a statement the callee no longer runs: ${s.slice(0, 100)}`));
        if (a.length === b.length && a.every((s, i) => s === b[i])) problems.push(`${k}: order differs`);
      }
      const ca = edgesOf(node).map((c) => (typeof c === 'string' ? c : `?${c.call}`));
      const cb = reg.calls.map((c) => (typeof c === 'string' ? c : `?${c.call}`));
      if (JSON.stringify(ca) !== JSON.stringify(cb)) problems.push(`${k}: calls ${JSON.stringify(cb)} but the source calls ${JSON.stringify(ca)}`);
    }
    expect(problems).toEqual([]);
    expect(Object.keys(CALLEES).length).toBeGreaterThanOrEqual(100);   // 103 at FOLLOW-7
  });

  it('every callee statement the source cannot spell out carries its SQL; every call the walk cannot name carries its reason', () => {
    const problems: string[] = [];
    for (const [k, node] of Object.entries(graph)) {
      const reg = CALLEES[k];
      if (!reg) continue;
      node.statements.forEach((s, i) => {
        const e = reg.statements[i];
        const obj = typeof e === 'string' ? null : e;
        if (!s.sqls && !(obj?.sql?.length && obj.sql.every((q) => q.length > 0 && q !== 'TODO') && obj.note)) problems.push(`${node.file}:${s.line} (${k}) builds its SQL at run time: write its shape in \`sql\` and how in \`note\``);
        if (obj?.handoff || obj?.notExplainable) problems.push(`${k}: a callee statement is a statement — EXPLAIN it`);
      });
      for (const c of reg.calls) if (typeof c !== 'string' && !(c.why && c.why.length >= 80 && c.why !== 'TODO')) problems.push(`${k}: ${c.call} is not followed and says too little why`);
    }
    expect(problems).toEqual([]);
  });

  it('every hand-off maps to callee statements, or is listed with the reason it cannot be followed', () => {
    const counts: Record<string, number> = {};
    const unfollowed: string[] = [];
    for (const h of handoffs) {
      const root = roots[h.at] as string;
      const nodes = reachable(graph, root);
      counts[h.at] = nodes.reduce((a, k) => a + (CALLEES[k]?.statements.length ?? 0), 0);
      for (const k of nodes) for (const c of CALLEES[k]?.calls ?? []) if (typeof c !== 'string') unfollowed.push(`${h.at} ${c.call}`);
      if (counts[h.at] === 0 && !unfollowed.some((u) => u.startsWith(`${h.at} `))) unfollowed.push(`${h.at} REACHES NOTHING AND SAYS NOT WHY`);
    }
    // the one hand-off the walk cannot follow: the outbox dispatcher hands the executor to whichever handlers are registered for the
    // event (dynamic) — the HOTFIX-2 gate proves each of them as kv_relay instead (relay-handlers-as-kv-relay.integration.spec.ts)
    expect(unfollowed).toEqual(['apps/api/src/core/outbox/outbox.dispatcher.ts:87 h.handle']);
    expect(Object.entries(counts).filter(([at, n]) => n === 0 && !at.startsWith('apps/api/src/core/outbox/')).map(([at]) => at)).toEqual([]);
  });

  it('no callee is refused or STOPPED any more (S-4 resolved by FOLLOW-11 R-1, dark behind membership_auto_lapse) — nothing is excused', () => {
    // PC-56 FOLLOW-10b P-2 / P-3: S-2 (findExpiringSoon) and S-3 (findDueToTimeout) left this list BY A GRANT (0267: SELECT on exactly the
    // columns each claim reads) and by dropping each claim's FOR UPDATE (released at the claim's own COMMIT, it guarded nothing). Both jobs
    // are registered clocks now, dark behind `batch_expiry_alerts` / `equipment_booking_timeout` (seeded OFF). S-4 — the membership lapse and
    // grace rule for a paid product — is the founder's, and stays STOPPED.
    // FOLLOW-8 B-1 resolved S-1 by CHANGING THE STATEMENT, not by a grant: the schedule job now writes through
    // BroadcastRepository.updateScheduleState (0179's kv_relay columns only), so updateState is no longer reachable from a hand-off and
    // its STOP entry left callees.js with it. The gate EXPLAINs the new statement as kv_relay, and pins that kv_relay's UPDATE columns
    // on tenant_broadcasts are still exactly 0179's seven.
    const stopped: string[] = [];
    for (const [k, node] of Object.entries(CALLEES)) {
      for (const e of node.statements) {
        if (typeof e === 'string') continue;
        if (e.stopped) stopped.push(`${k} ${e.stopped.split(':')[0]}`);
        if (e.refused) stopped.push(`${k} REFUSED (unexpected)`);
      }
    }
    // PC-56 FOLLOW-11 R-1: S-4 left the list — findDueForLapse is granted exactly (0269) and EXPLAINed like any callee statement.
    expect(stopped.sort()).toEqual([]);
  });

  it('the money hand-offs are followed into their callees (read and EXPLAINed only, never edited)', () => {
    const MONEY = [
      'apps/api/src/modules/payments/repositories/payout.repository.ts#PayoutRepository.claimQueued(systemTx)',
      'apps/api/src/modules/payments/repositories/settlement-line.repository.ts#SettlementLineRepository.findSellersWithOpenLines(tx)',
      'apps/api/src/modules/payments/repositories/payout-batch.repository.ts#PayoutBatchRepository.closeCandidates(tx)',
      'apps/api/src/modules/payments/repositories/payout-batch.repository.ts#PayoutBatchRepository.lockForClose(tx)',
      'apps/api/src/modules/payments/repositories/payout-batch.repository.ts#PayoutBatchRepository.itemsForClose(tx)',
      'apps/api/src/modules/payments/repositories/payout-batch.repository.ts#PayoutBatchRepository.update(tx)',
      'apps/api/src/modules/tenancy/repositories/subscription.repository.ts#SubscriptionRepository.findDueToRenew(tx)',
      'apps/api/src/modules/tenancy/repositories/subscription.repository.ts#SubscriptionRepository.findPeriodEndedWithDebt(tx)',
      'apps/api/src/modules/tenancy/repositories/saas-invoice.repository.ts#SaasInvoiceRepository.findOwingPastDue(tx)',
    ];
    for (const k of MONEY) expect([k, CALLEES[k]?.statements.length ?? 0]).toEqual([k, 1]);
  });
});
