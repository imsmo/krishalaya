// src/__tests__/follow15-owner-signs.spec.ts · PC-56 FOLLOW-15 — THE MONEY'S OWNER SIGNS; THE PLATFORM ONLY COUNTS (unit, no database).
//
// The live proofs (kv_app / kv_admin roles, the real chain, HTTP, the real backfill script) are follow15-owner-signs.integration.spec.ts.
// Here:
//   (1) the new flag `run_batch_approval` is SEEDED OFF in migration 0272 AND seed core/0009, and 0272 asserts it;
//   (2) 0272's batch trigger is 0270's machine (payout-batch.state.ts ∪ approved → executed) PLUS the ONE conditioned submit edge, with
//       prepared_by / prepared_at frozen except in it; no CHECK is touched; the admin edges stay gone; kv_app gains exactly two columns;
//   (3) R-2's definer returns aggregates only — its declared result columns are pinned, no payee / bank / user / note column;
//   (4) the state file owns the submit edge (Law 5); RunBatchService reads the flag FIRST (OFF ⇒ nothing read, claimed or written), refuses a
//       non-member by name, and audits the submit; the decision path still refuses the maker (SAME_PERSON) and, for a run batch, a
//       checker who is not a member (the lender rule);
//   (5) the five new refusal codes have en / hi / gu copy.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  PAYOUT_BATCH_STATUSES, PAYOUT_BATCH_TRANSITIONS, RUN_BATCH_SUBMIT_EDGE, assertMaySubmitRunBatch, canTransition, isRunBatchType,
} from '../modules/payments/domain/payout-batch.state';
import { approvalRefusal, rejectionRefusal, preflight } from '../modules/payments/domain/payout-approval';
import { RunBatchService, RUN_BATCH_APPROVAL_FLAG } from '../modules/payments/services/run-batch.service';
import en from '../core/i18n/locales/en';
import hi from '../core/i18n/locales/hi';
import gu from '../core/i18n/locales/gu';

const REPO = resolve(__dirname, '../../../..');
const read = (rel: string) => readFileSync(resolve(REPO, rel), 'utf8');
const M0272 = read('db/migrations/0272_follow15_run_batch_owner_signs.sql');
const SQL0272 = M0272.split('\n').filter((l) => !l.trimStart().startsWith('--')).join('\n');
const SEED_FLAGS = read('db/seeds/core/0009_feature_flags.sql');

function rowsOf(sql: string, key: string): string[][] {
  return sql.split('\n').filter((l) => l.trimStart().startsWith(`('${key}',`)).map((line) => {
    const m = /,\s*(true|false)\s*,\s*(\d+)\s*,\s*'([^']*)'\s*\)\s*,?\s*$/.exec(line);
    return m ? [m[1], m[2], m[3]] : ['UNPARSED'];
  });
}

describe('PC-56 FOLLOW-15 · (1) `run_batch_approval` is seeded OFF', () => {
  it('OFF (false, 100, no rules) in 0272 and in seed core/0009 — exactly one row each; 0272 asserts it', () => {
    expect(['migration', rowsOf(M0272, 'run_batch_approval')]).toEqual(['migration', [['false', '100', '{}']]]);
    expect(['seed', rowsOf(SEED_FLAGS, 'run_batch_approval')]).toEqual(['seed', [['false', '100', '{}']]]);
    expect(SQL0272).toContain(`IF flag IS DISTINCT FROM 'false/100/{}' THEN`);
    expect(RUN_BATCH_APPROVAL_FLAG).toBe('run_batch_approval');
  });
});

describe('PC-56 FOLLOW-15 · (2) 0272: the batch machine gains ONE conditioned edge and nothing else', () => {
  const arms = (() => {
    const from = SQL0272.indexOf('legal := CASE OLD.status\n');
    expect(from).toBeGreaterThan(-1);
    const body = SQL0272.slice(from, SQL0272.indexOf('ELSE false END', from));
    const out: Record<string, string[]> = {};
    for (const m of body.matchAll(/WHEN '([a-z_]+)'\s+THEN NEW\.status IN \(([^)]*)\)/g)) out[m[1]] = [...m[2].matchAll(/'([a-z_]+)'/g)].map((x) => x[1]).sort();
    return out;
  })();

  it('the CASE arms are still payout-batch.state.ts ∪ { approved → executed } (0270\'s, verbatim); open → approved | returned stay gone', () => {
    const want: Record<string, string[]> = {};
    for (const s of PAYOUT_BATCH_STATUSES) {
      const to = [...PAYOUT_BATCH_TRANSITIONS[s], ...(s === 'approved' ? ['executed'] : [])].sort();
      if (to.length) want[s] = to;
    }
    expect(arms).toEqual(want);
    expect(SQL0272).not.toMatch(/'approved', 'returned'\)/);
  });

  it('the submit edge is the state file\'s RUN_BATCH_SUBMIT_EDGE, NOT in the table (a bare move stays illegal), and the trigger admits it only in the submit shape', () => {
    expect([...RUN_BATCH_SUBMIT_EDGE]).toEqual(['open', 'pending_approval']);
    expect(canTransition('open', 'pending_approval')).toBe(false);
    expect(SQL0272).toContain("IF NOT legal AND OLD.status = 'open' AND NEW.status = 'pending_approval' THEN");
    for (const clause of [
      "AND (OLD.batch_type = 'loan_disbursement' OR left(OLD.batch_type, 5) = 'coop_')",
      'AND OLD.prepared_by IS NULL AND OLD.prepared_at IS NULL',
      'AND NEW.prepared_by IS NOT NULL AND NEW.prepared_at IS NOT DISTINCT FROM now()',
      'WHERE utr.user_id = NEW.prepared_by AND utr.tenant_id = OLD.tenant_id AND utr.is_active AND utr.deleted_at IS NULL',
      'AND NOT EXISTS (SELECT 1 FROM tenant_member_suspensions kvs',
      'PAYOUT_BATCH_ILLEGAL_TRANSITION (0272)',
    ]) expect([clause, SQL0272.includes(clause)]).toEqual([clause, true]);
    // the lender rule's checker half: a run batch is decided only by a live member of its tenant (every other type's decision unchanged)
    expect(SQL0272).toContain("IF OLD.status = 'pending_approval' AND NEW.status IN ('approved', 'rejected') AND OLD.tenant_id IS NOT NULL");
    expect(SQL0272).toContain('WHERE utr.user_id = NEW.decided_by AND utr.tenant_id = OLD.tenant_id AND utr.is_active AND utr.deleted_at IS NULL');
    expect(SQL0272).toContain('RUN_BATCH_CHECKER_NOT_MEMBER (0272)');
    // prepared_by / prepared_at stay frozen for every other write
    expect(SQL0272).toContain('OR ((NEW.prepared_by IS DISTINCT FROM OLD.prepared_by OR NEW.prepared_at IS DISTINCT FROM OLD.prepared_at) AND NOT submit)');
  });

  it('0270\'s named refusals are kept with their tags; the body guard asserts the live body is 0270\'s', () => {
    for (const n of ['PAYOUT_BATCH_INSERT_NOT_DRAFT (0268)', 'PAYOUT_BATCH_TERMINAL (0268)', 'PAYOUT_BATCH_EXECUTE_AT_EARLIER (0268)',
      'PAYOUT_BATCH_ILLEGAL_TRANSITION (0270)', 'PAYOUT_BATCH_FROZEN_FIELD (0270)']) expect([n, SQL0272.includes(n)]).toEqual([n, true]);
    expect(SQL0272).toContain("RAISE EXCEPTION '0272: assert_payout_batch_moves() is no longer 0270''s body");
    expect(SQL0272).toContain('LANGUAGE plpgsql SET search_path = public, pg_temp AS $$');
  });

  it('no CHECK is widened, no policy is added, and the only grant on a table is kv_app UPDATE (prepared_by, prepared_at)', () => {
    expect(SQL0272).not.toMatch(/\bCONSTRAINT\b/i);
    expect(SQL0272).not.toMatch(/\bCREATE POLICY\b|\bALTER POLICY\b|\bBYPASSRLS\b/i);
    const grants = [...SQL0272.matchAll(/^\s*GRANT [^;]+;/gm)].map((m) => m[0].trim());
    expect(grants).toEqual([
      'GRANT UPDATE (prepared_by, prepared_at) ON payout_batches TO kv_app;',
      'GRANT EXECUTE ON FUNCTION platform_payout_batch_summary() TO kv_admin;',
    ]);
    expect(SQL0272).toContain("'preflight', 'prepared_at',\n                                'prepared_by', 'status', 'updated_at']");
  });
});

describe('PC-56 FOLLOW-15 · (3) R-2: the platform counts — aggregates only', () => {
  const PII = /payee|bank|user|account|maker|checker|prepared_by|decided_by|note|phone|name|ifsc|vault/i;
  const declared = (() => {
    const m = /RETURNS TABLE \(([\s\S]*?)\)\nLANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS \$\$/.exec(SQL0272);
    expect(m).not.toBeNull();
    return (m as RegExpExecArray)[1].split(',').map((c) => c.trim().split(/\s+/)[0]);
  })();

  it('the definer\'s result is exactly the eight aggregate columns — and none names a person, an account or a note', () => {
    expect(declared).toEqual(['tenant_id', 'open_count', 'pending_approval_count', 'approved_count', 'executing_count', 'held_minor',
      'currency_code', 'oldest_pending_seconds']);
    for (const c of declared) expect([c, PII.test(c)]).toEqual([c, false]);
    // and the migration's own self-check pins the same list from pg_proc
    expect(SQL0272).toContain("ARRAY['tenant_id', 'open_count', 'pending_approval_count', 'approved_count', 'executing_count', 'held_minor',\n                                'currency_code', 'oldest_pending_seconds']");
  });

  it('pinned definer: REVOKE ALL FROM PUBLIC, EXECUTE to kv_admin only, asserted in the DO block', () => {
    expect(SQL0272).toContain('REVOKE ALL ON FUNCTION platform_payout_batch_summary() FROM PUBLIC;');
    expect(SQL0272).toContain("IF has_function_privilege('public', 'platform_payout_batch_summary()', 'EXECUTE')");
    expect(SQL0272).toContain("FOREACH r IN ARRAY ARRAY['kv_app', 'kv_relay', 'kv_wallet', 'kv_readonly', 'kv_partner'] LOOP");
  });
});

describe('PC-56 FOLLOW-15 · (4) the submit: the state file, the service, the checker', () => {
  it('assertMaySubmitRunBatch: only an open, maker-less loan / co-op run batch', () => {
    expect(() => assertMaySubmitRunBatch('open', 'loan_disbursement', null)).not.toThrow();
    expect(() => assertMaySubmitRunBatch('open', 'coop_dividend', null)).not.toThrow();
    expect(() => assertMaySubmitRunBatch('open', 'settlement', null)).toThrow(expect.objectContaining({ code: 'RUN_BATCH_NOT_A_RUN', httpStatus: 409 }));
    expect(() => assertMaySubmitRunBatch('open', 'coop_dividend', 'someone')).toThrow(expect.objectContaining({ code: 'RUN_BATCH_NOT_OPEN' }));
    for (const s of PAYOUT_BATCH_STATUSES.filter((x) => x !== 'open')) {
      expect(() => assertMaySubmitRunBatch(s, 'loan_disbursement', null)).toThrow(expect.objectContaining({ code: 'RUN_BATCH_NOT_OPEN' }));
    }
    expect([isRunBatchType('loan_disbursement'), isRunBatchType('coop_patronage_bonus'), isRunBatchType('coop'), isRunBatchType('wage')]).toEqual([true, true, false, false]);
  });

  const BATCH = { id: 'b1', tenantId: 't1', batchType: 'coop_dividend', status: 'open', preparedBy: null, itemsTotalMinor: 0n };
  // PC-56 FOLLOW-16 F15-1: the submit names its execution instant (the cut-off comes from the tenant setting; unset → the default)
  const NOW = new Date('2026-12-06T10:00:00Z');
  const SUBMIT_IN = { executeAt: new Date('2026-12-06T18:00:00Z') };
  function harness(o: { flag?: boolean; member?: boolean; batch?: unknown } = {}) {
    const tx = { query: jest.fn() };
    const repo = {
      getForSubmit: jest.fn(async () => (o.batch === undefined ? BATCH : o.batch)),
      isLiveMember: jest.fn(async () => o.member ?? true),
      submitRunBatch: jest.fn(async () => true),
      sumClaimed: jest.fn(async () => ({ sumMinor: 7000n, count: 2 })),
      setItemsTotal: jest.fn(async () => undefined),
      settingValue: jest.fn(async () => null),
    };
    const uow = { run: jest.fn(async (_t: string, fn: (tx: unknown) => unknown) => fn(tx)) };
    const idem = { remember: jest.fn(async (_k: string, _u: string, _e: string, fn: () => unknown) => fn()) };
    const flags = { isEnabled: jest.fn(async () => o.flag ?? true) };
    const audit = { write: jest.fn(async () => undefined) };
    const svc = new RunBatchService(uow as never, idem as never, repo as never, flags as never, audit as never);
    return { svc, repo, uow, idem, flags, audit };
  }

  it('flag OFF: RUN_BATCH_APPROVAL_OFF (409), asked per tenant, and NOTHING else — no idempotency claim, no transaction, no read', async () => {
    const h = harness({ flag: false });
    await expect(h.svc.submit('t1', 'u1', 'b1', 'k1', null, SUBMIT_IN, NOW)).rejects.toMatchObject({ code: 'RUN_BATCH_APPROVAL_OFF', httpStatus: 409 });
    expect(h.flags.isEnabled.mock.calls).toEqual([['run_batch_approval', { tenantId: 't1' }]]);
    expect([h.idem.remember.mock.calls.length, h.uow.run.mock.calls.length, h.repo.getForSubmit.mock.calls.length, h.audit.write.mock.calls.length]).toEqual([0, 0, 0, 0]);
  });

  it('flag ON, a member: open → pending_approval through the repository, items frozen, ONE audit row naming the maker; idempotent on the key', async () => {
    const h = harness();
    const r = await h.svc.submit('t1', 'u1', 'b1', 'k1', '10.0.0.9', SUBMIT_IN, NOW);
    expect(r).toEqual({ batchId: 'b1', batchType: 'coop_dividend', status: 'pending_approval', preparedBy: 'u1', itemsTotalMinor: '7000', count: 2, needsChecker: true,
      cutOffAt: '2026-12-06T17:30:00.000Z', executeAt: '2026-12-06T18:00:00.000Z' });
    expect(h.idem.remember.mock.calls[0].slice(0, 3)).toEqual(['k1', 'u1', 'payouts.batch.submit']);
    expect(h.repo.submitRunBatch.mock.calls[0].slice(1)).toEqual(['t1', 'b1', 'u1', { cutOffAt: new Date('2026-12-06T17:30:00Z'), executeAt: new Date('2026-12-06T18:00:00Z') }]);
    expect(h.repo.setItemsTotal.mock.calls[0].slice(1)).toEqual(['t1', 'b1', 7000n, 2]);
    expect(h.audit.write).toHaveBeenCalledTimes(1);
    expect((h.audit.write.mock.calls[0] as unknown[])[1]).toMatchObject({ tenantId: 't1', actorUserId: 'u1', action: 'payout.run_batch_submitted', entityId: 'b1',
      newValue: expect.objectContaining({ status: 'pending_approval', preparedBy: 'u1' }), ip: '10.0.0.9' });
  });

  it('a non-member (a token is not membership) → RUN_BATCH_MAKER_NOT_MEMBER (403); nothing moves, nothing is audited', async () => {
    const h = harness({ member: false });
    await expect(h.svc.submit('t1', 'stranger', 'b1', 'k1', null, SUBMIT_IN, NOW)).rejects.toMatchObject({ code: 'RUN_BATCH_MAKER_NOT_MEMBER', httpStatus: 403 });
    expect([h.repo.submitRunBatch.mock.calls.length, h.audit.write.mock.calls.length]).toEqual([0, 0]);
  });

  it('another tenant\'s (or no) batch → PAYOUT_BATCH_NOT_FOUND (404); a pending one → RUN_BATCH_NOT_OPEN; a uq race → PAYOUT_BATCH_ALREADY_PENDING', async () => {
    await expect(harness({ batch: null }).svc.submit('t1', 'u1', 'b1', 'k', null, SUBMIT_IN, NOW)).rejects.toMatchObject({ code: 'PAYOUT_BATCH_NOT_FOUND', httpStatus: 404 });
    await expect(harness({ batch: { ...BATCH, status: 'pending_approval', preparedBy: 'u0' } }).svc.submit('t1', 'u1', 'b1', 'k', null, SUBMIT_IN, NOW))
      .rejects.toMatchObject({ code: 'RUN_BATCH_NOT_OPEN' });
    const h = harness();
    h.repo.submitRunBatch.mockRejectedValueOnce(Object.assign(new Error('dup'), { code: '23505' }));
    await expect(h.svc.submit('t1', 'u1', 'b1', 'k', null, SUBMIT_IN, NOW)).rejects.toMatchObject({ code: 'PAYOUT_BATCH_ALREADY_PENDING', httpStatus: 409 });
  });

  it('the checker path is unchanged: the maker of a submitted run batch is refused SAME_PERSON on approve and on reject; another member passes the gate', () => {
    const b = { id: 'b1', tenantId: 't1', status: 'pending_approval', preparedBy: 'A', decidedBy: null, itemsTotalMinor: 100n,
      checkerThresholdMinor: null, cutOffAt: null, executeAt: null };
    const pre = preflight({ itemCount: 1, itemsTotalMinor: 100n, kycVerifiedCount: 1, serverSumMinor: 100n, availableMinor: 1000n, frozenPayeeCount: 0 });
    const now = new Date('2026-12-06T10:00:00Z');
    expect(approvalRefusal(b, 'A', now, pre)).toBe('PAYOUT_BATCH_SAME_PERSON');
    expect(rejectionRefusal(b, 'a reason long enough to pass the floor', now, 'A')).toBe('PAYOUT_BATCH_SAME_PERSON');
    expect(approvalRefusal(b, 'B', now, pre)).toBeNull();
  });
});

describe('PC-56 FOLLOW-15 · (5) the refusals speak en / hi / gu', () => {
  it.each(['RUN_BATCH_APPROVAL_OFF', 'RUN_BATCH_NOT_OPEN', 'RUN_BATCH_NOT_A_RUN', 'RUN_BATCH_MAKER_NOT_MEMBER', 'RUN_BATCH_CHECKER_NOT_MEMBER'])('%s', (code) => {
    const key = `error.${code}` as keyof typeof en;
    for (const [lang, cat] of [['en', en], ['hi', hi], ['gu', gu]] as const) {
      const v = (cat as Record<string, string>)[key];
      expect([lang, typeof v === 'string' && v.length > 10]).toEqual([lang, true]);
    }
    expect((hi as Record<string, string>)[key]).not.toBe((en as Record<string, string>)[key]);
    expect((gu as Record<string, string>)[key]).not.toBe((en as Record<string, string>)[key]);
  });
});
