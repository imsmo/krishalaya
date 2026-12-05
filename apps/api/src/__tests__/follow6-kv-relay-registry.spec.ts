// src/__tests__/follow6-kv-relay-registry.spec.ts · PC-56 FOLLOW-6 N-5 — the kv_relay statement registry is COMPLETE (static, no DB).
//
// The N-5 gate (follow6-kv-relay-grants.integration.spec.ts) EXPLAINs, as kv_relay, every statement in test/kv-relay/statements.js. That
// is only worth something if the registry cannot fall behind the code. This spec runs the tenant-guard rule — the same detection that
// counts these files on the allow-list — over every file whose allow-list entry says kv_relay, and requires the registry to list
// EXACTLY the statements found, in source order. A job that gains a statement, loses one or changes one fails here, before review.
import { createRequire } from 'node:module';

const load = createRequire(__filename);
type Found = { src: string; line: number; sqls: string[] | null; adapter: boolean };
type Entry = string | { src: string; sql?: string[]; types?: string[][]; handoff?: string; notExplainable?: string; executes?: string; stopped?: string; note?: string; refused?: Array<{ sql: string; why: string }> };
const { extractAll, kvRelayFiles } = load('../../test/kv-relay/extract.js') as { extractAll: () => Record<string, Found[]>; kvRelayFiles: () => string[] };
const REGISTRY = load('../../test/kv-relay/statements.js') as Record<string, Entry[]>;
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

  it('the known refusals are named: M-1 STOPPED for the founder, N-3 a founder question — and nothing else is excused', () => {
    const stopped: string[] = []; const refused: string[] = [];
    for (const [file, entries] of Object.entries(REGISTRY)) {
      for (const e of entries) {
        if (typeof e === 'string') continue;
        if (e.stopped) stopped.push(`${file} ${e.stopped}`);
        for (const r of e.refused ?? []) refused.push(`${file} ${r.why.split(':')[0]}`);
      }
    }
    expect(stopped).toEqual(['apps/worker/src/jobs/pending-plan-change.job.ts STOPPED for the founder (FOLLOW-6 M-1)']);
    expect(refused).toEqual(['apps/worker/src/jobs/retention-enforcer.job.ts N-3 (FOLLOW-6)']);
  });
});
