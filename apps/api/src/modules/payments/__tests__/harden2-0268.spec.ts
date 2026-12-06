// modules/payments/__tests__/harden2-0268.spec.ts · PC-56 HARDEN-2 (0268), static: the matrices in the migration ARE the state files.
// Read from the migration's own text (comments stripped) and compared with the EXPORTED tables — so the database and the domain cannot
// drift: an edge added to payout.state.ts / payout-batch.state.ts without 0268's successor fails here, and so does the reverse.
import * as fs from 'node:fs';
import * as path from 'node:path';
import { PAYOUT_STATUSES, PAYOUT_TRANSITIONS, type PayoutStatus } from '../domain/payout.state';
import { PAYOUT_BATCH_STATUSES, PAYOUT_BATCH_TRANSITIONS } from '../domain/payout-batch.state';
import { approvalRefusal, needsChecker, rejectionRefusal, preflight } from '../domain/payout-approval';

const FILE = path.join(__dirname, '..', '..', '..', '..', '..', '..', 'db', 'migrations', '0268_harden2_payout_gate_trusts_no_one.sql');
const sql = fs.readFileSync(FILE, 'utf8').split('\n').filter((l) => !l.trimStart().startsWith('--')).join('\n');

/** The `WHEN 'x' THEN NEW.status[::text] IN (...)` arms of the CASE that follows `anchor`. */
function caseArms(anchor: string): Record<string, string[]> {
  const from = sql.indexOf(anchor);
  expect(from).toBeGreaterThan(-1);
  const body = sql.slice(from, sql.indexOf('ELSE false END', from));
  const arms: Record<string, string[]> = {};
  for (const m of body.matchAll(/WHEN '([a-z_]+)'\s+THEN NEW\.status(?:::text)? IN \(([^)]*)\)/g)) {
    arms[m[1]] = [...m[2].matchAll(/'([a-z_]+)'/g)].map((x) => x[1]).sort();
  }
  return arms;
}

/** What one persist may write, from the domain table: several steps, never through queued; into queued only by the direct edge. */
function reach(from: PayoutStatus): string[] {
  const seen = new Set<PayoutStatus>();
  const stack: PayoutStatus[] = [...PAYOUT_TRANSITIONS[from]];
  while (stack.length) {
    const s = stack.pop() as PayoutStatus;
    if (seen.has(s)) continue;
    seen.add(s);
    if (s !== 'queued') stack.push(...PAYOUT_TRANSITIONS[s]);
  }
  return [...seen].filter((t) => t !== from && (t !== 'queued' || PAYOUT_TRANSITIONS[from].includes('queued'))).sort();
}

describe('HARDEN-2 · 0268 · the comments name each state file and the line its table is on (kept true)', () => {
  const raw = fs.readFileSync(FILE, 'utf8');
  const lineOf = (rel: string, decl: string) => fs.readFileSync(path.join(__dirname, '..', 'domain', rel), 'utf8').split('\n').findIndex((l) => l.startsWith(decl)) + 1;
  it('payout.state.ts PAYOUT_TRANSITIONS and payout-batch.state.ts PAYOUT_BATCH_TRANSITIONS, at their real lines', () => {
    const p = lineOf('payout.state.ts', 'export const PAYOUT_TRANSITIONS');
    const b = lineOf('payout-batch.state.ts', 'export const PAYOUT_BATCH_TRANSITIONS');
    expect(p).toBeGreaterThan(0); expect(b).toBeGreaterThan(0);
    expect(raw).toContain(`apps/api/src/modules/payments/domain/payout.state.ts, PAYOUT_TRANSITIONS (line ${p})`);
    expect(raw).toContain(`apps/api/src/modules/payments/domain/payout-batch.state.ts, PAYOUT_BATCH_TRANSITIONS (line ${b})`);
  });
});

describe('HARDEN-2 · 0268 · the payout gate\'s matrix is payout.state.ts', () => {
  const arms = caseArms('legal := CASE OLD.status::text');
  it('every status with a way out has exactly the arm the domain table generates; terminal ones have none', () => {
    const want: Record<string, string[]> = {};
    for (const s of PAYOUT_STATUSES) { const r = reach(s); if (r.length) want[s] = r; }
    expect(arms).toEqual(want);
    expect(arms.reversed).toBeUndefined();
    expect(arms.cancelled).toBeUndefined();
  });
  it('the only arm containing queued is failed\'s — the machine\'s own retry edge', () => {
    expect(Object.entries(arms).filter(([, to]) => to.includes('queued')).map(([f]) => f)).toEqual(['failed']);
    expect(PAYOUT_TRANSITIONS.failed).toContain('queued');
  });
  it('the refusal is named, 23514, and the retry must clear batch_id', () => {
    expect(sql).toContain('PAYOUT_ILLEGAL_TRANSITION (0268)');
    expect(sql).toContain("IF OLD.status = 'failed' AND NEW.status = 'queued' AND NEW.batch_id IS NOT NULL THEN");
  });
});

describe('HARDEN-2 · 0268 · the batch matrix is payout-batch.state.ts plus three named edges', () => {
  const arms = caseArms('legal := CASE OLD.status\n');
  const EXTRA: Record<string, string[]> = { approved: ['executed'], open: ['approved', 'returned'] };
  it('each arm = the domain table\'s edges ∪ the named extras (approved → executed; open → approved | returned), nothing else', () => {
    const want: Record<string, string[]> = {};
    for (const s of PAYOUT_BATCH_STATUSES) {
      const to = [...PAYOUT_BATCH_TRANSITIONS[s], ...(EXTRA[s] ?? [])].sort();
      if (to.length) want[s] = to;
    }
    expect(arms).toEqual(want);
    expect(arms.approved).not.toContain('pending_approval');
    expect(arms.pending_approval).not.toContain('executing');
  });
  it('the trigger is BEFORE INSERT OR UPDATE (every column); the frozen list, the born-draft rule and the earlier-execute_at rule are named', () => {
    expect(sql).toContain('BEFORE INSERT OR UPDATE ON payout_batches');
    for (const n of ['PAYOUT_BATCH_INSERT_NOT_DRAFT', 'PAYOUT_BATCH_TERMINAL', 'PAYOUT_BATCH_ILLEGAL_TRANSITION', 'PAYOUT_BATCH_EXECUTE_AT_EARLIER', 'PAYOUT_BATCH_FROZEN_FIELD']) {
      expect([n, sql.includes(`${n} (0268)`)]).toEqual([n, true]);
    }
    for (const c of ['tenant_id', 'batch_type', 'prepared_by', 'prepared_at', 'cut_off_at', 'execute_at', 'checker_threshold_minor', 'created_at']) {
      expect([c, sql.includes(`NEW.${c} IS DISTINCT FROM OLD.${c}`)]).toEqual([c, true]);
    }
  });
});

describe('HARDEN-2 · 0268 · two people, always (R-4)', () => {
  it('the CHECK is unconditional: it reads no threshold and no total', () => {
    const add = sql.slice(sql.indexOf('ADD CONSTRAINT ck_payout_batch_maker_ne_checker'));
    const ck = add.slice(0, add.indexOf(';'));
    expect(ck).toContain('CHECK (decided_by IS NULL OR (prepared_by IS NOT NULL AND decided_by <> prepared_by)) NOT VALID');
    expect(ck).not.toMatch(/threshold|items_total/);
    expect(sql).toContain('ALTER TABLE payout_batches VALIDATE CONSTRAINT ck_payout_batch_maker_ne_checker');
    expect(sql).toContain('ALTER TABLE payout_batches VALIDATE CONSTRAINT ck_payout_batch_approval_evidence');
  });
  it('the domain agrees: needsChecker is always true, the maker is refused by name for approval and rejection', () => {
    expect(needsChecker(0n, 10_000_000n)).toBe(true);
    const NOW = new Date('2026-12-06T10:00:00Z');
    const b = { id: 'b', tenantId: 't', status: 'pending_approval', preparedBy: 'm', decidedBy: null, itemsTotalMinor: 1n,
      checkerThresholdMinor: 10_000_000n, cutOffAt: new Date('2026-12-06T17:30:00Z'), executeAt: new Date('2026-12-06T18:00:00Z') };
    const pre = preflight({ itemCount: 1, itemsTotalMinor: 1n, kycVerifiedCount: 1, serverSumMinor: 1n, availableMinor: 10n, frozenPayeeCount: 0 });
    expect(approvalRefusal(b, 'm', NOW, pre)).toBe('PAYOUT_BATCH_SAME_PERSON');
    expect(rejectionRefusal(b, 'a reason long enough to pass the floor', NOW, 'm')).toBe('PAYOUT_BATCH_SAME_PERSON');
  });
});

describe('HARDEN-2 · 0268 · the rest of the brief is in the file', () => {
  it('search_path is generated from the catalogue and asserted; the two named invoker functions are covered by that sweep', () => {
    expect(sql).toContain("EXECUTE format('ALTER FUNCTION %s SET search_path = public, pg_temp', f.sig)");
    expect(sql).toContain("trigger functions without search_path = public, pg_temp");
  });
  it('the payee-ownership definer is pinned and revoked from PUBLIC; the gate calls it on INSERT and on the paying exit', () => {
    expect(sql).toContain('LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp');
    expect(sql).toContain('REVOKE ALL ON FUNCTION kv_payout_destination_owned(uuid, uuid, uuid) FROM PUBLIC');
    expect(sql).toContain('kv_payout_destination_owned(OLD.bank_account_id, OLD.user_id, OLD.tenant_id)');
    expect(sql).toContain('kv_payout_destination_owned(NEW.bank_account_id, NEW.user_id, NEW.tenant_id)');
  });
  it('the body guards stand before every CREATE OR REPLACE of an earlier wave\'s function', () => {
    for (const g of ["no longer 0260''s bodies", "no longer 0261''s body", "no longer 0262''s body"]) expect([g, sql.includes(g)]).toEqual([g, true]);
  });
  it('0262\'s trigger fires on user_id and tenant_id; the seat freeze is named', () => {
    expect(sql).toContain('BEFORE INSERT OR UPDATE OF role_id, is_active, approved_at, deleted_at, user_id, tenant_id ON user_tenant_roles');
    expect(sql).toContain('USER_TENANT_ROLE_SEAT_FROZEN');
  });
  it('grants only narrow: REVOKE before every GRANT, and no GRANT is table-wide', () => {
    for (const m of sql.matchAll(/GRANT (INSERT|UPDATE)\s*(\(?)/g)) expect(m[2]).toBe('(');
    expect(sql).toContain('REVOKE INSERT, UPDATE ON payout_batches FROM kv_app, kv_relay, kv_admin');
    expect(sql).toContain('REVOKE INSERT, UPDATE ON subscriptions FROM kv_relay');
    expect(sql).toContain('REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON sms_spend_daily FROM kv_app');
  });
});
