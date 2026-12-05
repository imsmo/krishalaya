// apps/api/src/__tests__/harden1b-0261.spec.ts
// PC-56 HARDEN-1b (0261) — the static half. The live half (every probe, against the real schema) is
// harden1b-definers-erasure-consent.integration.spec.ts. This file pins what a unit run can see without a database:
//   1. THE SURVEY AS A TEST: every `UPDATE data_subject_requests SET …` in the request tier, the worker and admin-api assigns only columns
//      0261 grants to the role that runs it; the request tier's INSERT names only the columns kv_app may insert. A new writer of a new
//      column fails HERE first, by name, instead of as 42501 in production.
//   2. The DSR state machine in 0261's trigger is EXACTLY the api entity's NEXT, which is admin-api dsr.state.ts TRANSITIONS plus the
//      executor's moves its header names.
//   3. The kept narrow grants have their writers: the worker job that calls ensure_partitions (kv_relay), ai-services' INSERT columns.
//   4. pending_earnings is one blocker in TypeScript and SQL.
import * as fs from 'node:fs';
import * as path from 'node:path';
import { ERASURE_BLOCKERS, erasureBlockers } from '../modules/identity/domain/erasure.rules';

const repoRoot = path.join(__dirname, '..', '..', '..', '..');
const read = (...p: string[]) => fs.readFileSync(path.join(repoRoot, ...p), 'utf8');
const sql0261 = () => read('db', 'migrations', '0261_harden1b_definers_erasure_consent.sql')
  .split('\n').filter((l) => !l.trimStart().startsWith('--')).join('\n');

/** The columns of a `GRANT <priv> (a, b, …) ON <table> TO <role>` in 0261. */
const granted = (priv: string, table: string, role: string): Set<string> => {
  const m = new RegExp(`GRANT ${priv} \\(([^)]*)\\)\\s+ON ${table} TO ${role};`).exec(sql0261());
  if (!m) throw new Error(`0261 grants no column ${priv} on ${table} to ${role}`);
  return new Set(m[1].split(',').map((c) => c.trim()).filter(Boolean));
};

/** Every `UPDATE data_subject_requests [d] SET … WHERE` in a source file → the columns it assigns. */
const writers = (src: string): Array<{ cols: string[]; text: string }> => {
  const out: Array<{ cols: string[]; text: string }> = [];
  const re = /UPDATE data_subject_requests(?:\s+[a-z])?\s+SET\s+([\s\S]*?)\s+WHERE/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src)) !== null) {
    const cols = m[1].split(',').map((a) => a.split('=')[0].trim()).filter((c) => /^[a-z_]+$/.test(c));
    out.push({ cols, text: m[0].replace(/\s+/g, ' ') });
  }
  return out;
};

/** `{ a: ['x','y'], … }` → Map, from a TS object literal of string arrays. */
const machine = (src: string): Map<string, string[]> => {
  const out = new Map<string, string[]>();
  const re = /(\w+):\s*\[([^\]]*)\]/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src)) !== null) out.set(m[1], (m[2].match(/'([a-z_]+)'/g) ?? []).map((x) => x.slice(1, -1)).sort());
  return out;
};

describe('PC-56 HARDEN-1b · 0261 · static (unit)', () => {
  it('1 · the survey as a test: every data_subject_requests UPDATE writes only the columns 0261 grants to the role that runs it', () => {
    const cases: Array<{ file: string[]; role: string; n: number }> = [
      { file: ['apps', 'api', 'src', 'modules', 'identity', 'repositories', 'data-subject-request.repository.ts'], role: 'kv_app', n: 1 },
      { file: ['apps', 'api', 'src', 'modules', 'identity', 'jobs', 'dpdp-erasure-cooling.job.ts'], role: 'kv_app', n: 1 },
      { file: ['apps', 'worker', 'src', 'jobs', 'dpdp-erasure-cooling.job.ts'], role: 'kv_relay', n: 1 },
      { file: ['apps', 'admin-api', 'src', 'modules', 'compliance-ops', 'repositories', 'compliance.repository.ts'], role: 'kv_admin', n: 2 },
    ];
    for (const c of cases) {
      const allowed = granted('UPDATE', 'data_subject_requests', c.role);
      const ws = writers(read(...c.file));
      expect([c.file.join('/'), ws.length]).toEqual([c.file.join('/'), c.n]);
      for (const w of ws) {
        expect(w.cols.length).toBeGreaterThan(0);
        expect([c.role, w.text, w.cols.filter((col) => !allowed.has(col))]).toEqual([c.role, w.text, []]);
      }
    }
    // nobody may move what the executor trusts
    for (const role of ['kv_app', 'kv_relay', 'kv_admin']) {
      const g = granted('UPDATE', 'data_subject_requests', role);
      for (const col of ['user_id', 'request_type', 'created_at', 'cooling_ends_at', 'id', 'completed_at', 'erasure_summary']) expect([role, col, g.has(col)]).toEqual([role, col, false]);
    }
    // the request tier's INSERT names exactly the columns kv_app may insert
    const ins = /INSERT INTO data_subject_requests \(([^)]*)\)/.exec(read('apps', 'api', 'src', 'modules', 'identity', 'repositories', 'data-subject-request.repository.ts'));
    expect(ins).not.toBeNull();
    expect(ins![1].split(',').map((c) => c.trim()).sort()).toEqual([...granted('INSERT', 'data_subject_requests', 'kv_app')].sort());
  });

  it('2 · the trigger\'s DSR state machine IS the api entity\'s NEXT, which is admin-api dsr.state.ts + the executor moves its header names', () => {
    const sql = sql0261();
    const trig = new Map<string, string[]>();
    const re = /WHEN '(\w+)' THEN NEW\.status IN \(([^)]*)\)/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(sql)) !== null) trig.set(m[1], (m[2].match(/'([a-z_]+)'/g) ?? []).map((x) => x.slice(1, -1)).sort());
    const entitySrc = read('apps', 'api', 'src', 'modules', 'identity', 'domain', 'data-subject-request.entity.ts');
    const next = machine(/const NEXT: Record<DsrStatus, DsrStatus\[\]> = \{([^}]*)\}/.exec(entitySrc)![1]);
    // terminal states have no WHEN arm (ELSE false); every other one matches exactly
    for (const [from, to] of next) expect([from, trig.get(from) ?? []]).toEqual([from, to]);
    expect([...trig.keys()].sort()).toEqual([...next.entries()].filter(([, to]) => to.length > 0).map(([f]) => f).sort());
    const stateSrc = read('apps', 'admin-api', 'src', 'modules', 'compliance-ops', 'domain', 'dsr.state.ts');
    const ops = machine(/const TRANSITIONS[^{]*\{([^}]*)\}/.exec(stateSrc)![1]);
    const executor: Array<[string, string]> = [['in_progress', 'blocked'], ['blocked', 'in_progress'], ['blocked', 'completed']];
    expect(stateSrc).toContain('in_progress ⇄ blocked → completed');
    const union = new Map<string, string[]>([...ops.entries()].map(([k, v]) => [k, [...v]]));
    for (const [f, t] of executor) union.get(f)!.push(t);
    for (const [f, t] of union) expect([f, [...new Set(t)].sort()]).toEqual([f, next.get(f)]);
    expect(sql).toMatch(/OLD\.status = 'completed'\s+AND \(NEW\.completed_at IS DISTINCT FROM OLD\.completed_at OR NEW\.erasure_summary IS DISTINCT FROM OLD\.erasure_summary\)/);
  });

  it('3 · the kept narrow grants have their writers (ensure_partitions ← the worker as kv_relay; ai_inferences INSERT ← ai-services as kv_relay)', () => {
    const sql = sql0261();
    expect(sql).toContain('GRANT EXECUTE ON PROCEDURE ensure_partitions(integer) TO kv_relay;');
    expect((sql.match(/GRANT EXECUTE/g) ?? []).length).toBe(1);
    expect(read('apps', 'worker', 'src', 'jobs', 'ensure-partitions.job.ts')).toContain(`CALL ensure_partitions()`);
    expect(read('apps', 'worker', 'src', 'registry.ts')).toMatch(/^\s+ensurePartitionsJob,$/m);
    expect(read('apps', 'worker', 'src', 'config.ts')).toMatch(/worker must connect as kv_relay/);
    const py = read('apps', 'ai-services', 'src', 'common', 'inference_logger.py');
    const pyCols = /INSERT INTO ai_inferences\s*\(([^)]*)\)/.exec(py)![1].split(',').map((c) => c.trim()).sort();
    expect(pyCols).toEqual([...granted('INSERT', 'ai_inferences', 'kv_relay')].sort());
    expect(read('apps', 'ai-services', '.env.example')).toMatch(/INFERENCE_LOG_DB_URL=postgres:\/\/kv_relay:/);
    for (const f of ['promo-budget-watch.job.ts', 'festival-campaign-scheduler.job.ts']) {
      expect(read('apps', 'api', 'src', 'modules', 'promotions', 'jobs', f)).toMatch(/kv_relay/);
    }
    expect(read('apps', 'api', 'src', 'modules', 'promotions', 'repositories', 'promotion.repository.ts')).toMatch(/FROM promotions[\s\S]*?FOR UPDATE SKIP LOCKED/);
    expect([...granted('UPDATE', 'promotions', 'kv_relay')]).toEqual(['updated_at']);
  });

  it('4 · pending_earnings is one blocker in TypeScript and SQL (figures, the block function\'s known list, the executor\'s named refusal)', () => {
    expect(ERASURE_BLOCKERS).toContain('pending_earnings');
    expect(erasureBlockers(Object.fromEntries(ERASURE_BLOCKERS.map((k) => [k, k === 'pending_earnings' ? 1 : 0])))).toEqual(['pending_earnings']);
    const sql = sql0261();
    expect(sql).toContain(`''pending_earnings'', (\\n`);
    expect(sql).toContain(`''authority_membership'',\\n                                   ''pending_earnings''];`);
    expect(sql).toContain('PENDING_EARNINGS (0261)');
  });

  it('5 · the shape of 0261: the guards, the revokes, RLS, the sweep', () => {
    const sql = sql0261();
    expect((sql.match(/PARTITION_SYNC_NOT_A_PARTITION \(0261\)/g) ?? []).length).toBe(2);
    expect(sql).toMatch(/REVOKE EXECUTE ON %s %s FROM PUBLIC/);
    expect(sql).toMatch(/ALTER %s %s SET search_path = public, pg_temp/);
    expect(sql).toContain('ALTER TABLE data_subject_requests FORCE ROW LEVEL SECURITY;');
    expect(sql).toContain('ALTER TABLE credit_score_consents FORCE ROW LEVEL SECURITY;');
    expect(sql).toContain('REVOKE INSERT, UPDATE, DELETE ON credit_score_consents FROM kv_relay;');
    expect(sql).toContain('REVOKE INSERT, UPDATE, DELETE, REFERENCES, TRIGGER ON bank_accounts FROM kv_admin;');
    expect(sql).toContain('REVOKE DELETE, REFERENCES, TRIGGER ON payout_batches FROM kv_admin;');
    expect(sql).toContain('REVOKE INSERT, UPDATE ON payout_batches FROM kv_wallet;');
    expect(sql).toContain('REVOKE INSERT, UPDATE, DELETE ON scheme_applications, scheme_application_events FROM kv_relay;');
    expect(sql).not.toMatch(/GRANT [A-Z, ]+ ON [a-z_, ]+ TO PUBLIC/i);
  });
});
