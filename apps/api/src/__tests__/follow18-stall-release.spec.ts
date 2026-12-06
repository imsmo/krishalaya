// src/__tests__/follow18-stall-release.spec.ts · PC-56 FOLLOW-18 D-1 — AN APPROVED BATCH ALWAYS FINISHES (unit, no database).
//
// The live proofs (a kv_relay login, kv_app under RLS, the real payouts trigger, the real close) are follow18-stall-release.integration.spec.ts
// and the STALL RELEASE MATRIX / PAYOUT_ATTEMPTS_KEPT cases in harden2-payout-gate.integration.spec.ts. Here:
//   (1) the flag `payout_batch_stall_release` is seeded OFF in 0275 AND seed core/0009 (platform-wide shape), and the code names it;
//   (2) 0275 changes EXACTLY two places of 0274's payouts trigger — the release line, and the attempts block — and keeps every other line;
//       the never-sent terms and the 72 h grace are IN THE TRIGGER, and are the same as the code's; no grant, no CHECK, no other function;
//   (3) the RULE lives in payout-batch.state.ts (Law 5): never-sent, stalled, the step;
//   (4) the clock reads its flag FIRST (OFF → no connection, no query); ON it claims, then releases each batch in its own tenant, and reports
//       a refusal by name;
//   (5) the service: lock → items → release ONLY the never-sent → one audit row per payout (system) → one outbox event to the maker;
//   (6) "never sent" stands on P2: the provider is called from exactly one place, on payouts the claim committed first;
//   (7) the notice: a map row to the maker, a catalogue row, push + in-app × en / hi / gu, the variables really in the payload, no amount;
//   (8) the clock is in SCHEDULED_JOB_REGISTRY at the cadence table's interval.
import 'reflect-metadata';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { join, resolve } from 'node:path';
import { NestFactory } from '@nestjs/core';
import type { INestApplication } from '@nestjs/common';
import { SCHEDULED_JOB_REGISTRY, ScheduledJobRegistry } from '../core/jobs/scheduled-job.registry';
import { CLOCK_CADENCE_MS } from '../core/jobs/clock-cadence';
import {
  PAYOUT_BATCH_STATUSES, PAYOUT_BATCH_STALL_GRACE_HOURS, PAYOUT_BATCH_STALL_GRACE_MS, STALL_RELEASE_BATCH_STATUSES,
  isStalledBatch, neverSent, stallReleaseFor, type PayoutBatchStatus, type PayoutSendMarks,
} from '../modules/payments/domain/payout-batch.state';
import { PayoutBatchStallReleaseJob, PAYOUT_BATCH_STALL_RELEASE_FLAG, PAYOUT_BATCH_STALL_RELEASE_JOB } from '../modules/payments/jobs/payout-batch-stall-release.job';
import { PayoutBatchStallReleaseService, PAYOUT_BATCH_ITEMS_RELEASED_EVENT } from '../modules/payments/services/payout-batch-stall-release.service';
import { NOTIFICATION_EVENT_MAP } from '../modules/communication/events/notification-event-map';

const REPO = resolve(__dirname, '../../../..');
const read = (rel: string) => readFileSync(resolve(REPO, rel), 'utf8');
const fresh = () => randomBytes(24).toString('hex');
const M0275 = read('db/migrations/0275_follow18_approved_batch_always_finishes.sql');
const M0274 = read('db/migrations/0274_follow17b_undecided_batch_expires.sql');
const SEED_FLAGS = read('db/seeds/core/0009_feature_flags.sql');
const SEED_NOTICES = read('db/seeds/core/0007_notification_events_templates.sql');
const REPO_SRC = read('apps/api/src/modules/payments/repositories/payout-batch.repository.ts');
const H = 3_600_000;

function rowsOf(sql: string, key: string): string[][] {
  return sql.split('\n').filter((l) => l.trimStart().startsWith(`('${key}',`)).map((line) => {
    const m = /,\s*(true|false)\s*,\s*(\d+)\s*,\s*'([^']*)'\s*\)\s*,?\s*$/.exec(line);
    return m ? [m[1], m[2], m[3]] : ['UNPARSED'];
  });
}
function bodyIn(sql: string): string {
  const from = sql.indexOf('\nCREATE OR REPLACE FUNCTION assert_payout_batch_approved()') + 1;
  return sql.slice(from, sql.indexOf('\n$$;', from) + 4);
}
function methodSrc(src: string, name: string): string {
  const from = src.indexOf(`  async ${name}(`);
  const next = src.indexOf('\n  async ', from + 10);
  return src.slice(from, next < 0 ? undefined : next);
}
/** The never-sent terms as each SQL writes them (alias-free), and the grace. */
const NEVER_SENT_TERMS = ['auto_attempts = 0', 'gateway_payout_id IS NULL', 'failure_code IS NULL', 'failure_reason IS NULL', 'next_retry_at IS NULL'];
const GRACE_SQL = `interval '${PAYOUT_BATCH_STALL_GRACE_HOURS} hours'`;

describe('PC-56 FOLLOW-18 · (1) the flag is seeded OFF', () => {
  it('payout_batch_stall_release: OFF (is_enabled false, rollout 100, no rules) in 0275 and in seed core/0009 — exactly one row each', () => {
    expect(rowsOf(M0275, 'payout_batch_stall_release')).toEqual([['false', '100', '{}']]);
    expect(rowsOf(SEED_FLAGS, 'payout_batch_stall_release')).toEqual([['false', '100', '{}']]);
    expect(M0275).toContain("IF NOT EXISTS (SELECT 1 FROM feature_flags WHERE key = 'payout_batch_stall_release' AND is_enabled = false) THEN");
    expect(PAYOUT_BATCH_STALL_RELEASE_FLAG).toBe('payout_batch_stall_release');
  });
});

describe('PC-56 FOLLOW-18 · (2) 0275 changes TWO places of the payouts trigger — and keeps every other line of 0274\'s body', () => {
  const OLD = "      IF NOT (COALESCE(attach_to = 'pending_approval' AND attach_tenant = NEW.tenant_id, false) OR COALESCE(release_from IN ('rejected', 'expired'), false)) THEN   -- 0274 (FOLLOW-17b): an expired batch releases as a rejected one does";
  const before = bodyIn(M0274).split('\n');
  const after = bodyIn(M0275).split('\n');
  it('the new body is 0274\'s body with the release line replaced and ONE block inserted before the batch_id rules — every other line verbatim', () => {
    const at = after.indexOf('  IF NEW.batch_id IS DISTINCT FROM OLD.batch_id THEN');
    const start = after.findIndex((l) => l.startsWith('  -- 0275 (FOLLOW-18): the attempt counter'));
    expect(start).toBeGreaterThan(0);
    const inserted = after.slice(start, at);
    const rest = [...after.slice(0, start), ...after.slice(at)];
    expect(rest.length).toBe(before.length);
    const diff = before.map((l, i) => [i, l, rest[i]] as const).filter(([, a, b]) => a !== b);
    expect(diff.map(([i, a]) => [i, a])).toEqual([[before.indexOf(OLD), OLD]]);
    expect(inserted.join('\n')).toContain('IF NEW.auto_attempts < OLD.auto_attempts OR (OLD.status = \'failed\' AND NEW.status = \'queued\' AND NEW.auto_attempts <= OLD.auto_attempts) THEN');
    expect(inserted.join('\n')).toContain('PAYOUT_ATTEMPTS_KEPT (0275)');
    expect(inserted[inserted.length - 1]).toBe('');
  });
  it('the release arm: rejected / expired as before, and approved / executing ONLY with every never-sent term on OLD and the grace — the code\'s own', () => {
    const line = after.find((l) => l.includes('; 0275 (FOLLOW-18): a NEVER-SENT payout')) ?? '';
    expect(line).toContain("COALESCE(release_from IN ('rejected', 'expired'), false)");
    const arm = /COALESCE\(release_from IN \('approved', 'executing'\) (.*), false\)\) THEN/.exec(line)?.[1] ?? '';
    for (const t of NEVER_SENT_TERMS) expect([t, arm.includes(`OLD.${t}`)]).toEqual([t, true]);
    expect(arm).toContain(`sb.execute_at IS NOT NULL AND now() > sb.execute_at + ${GRACE_SQL}`);
    expect(line).not.toMatch(/'executed'|'failed'|'open'/);
    expect(PAYOUT_BATCH_STALL_GRACE_HOURS).toBe(72);
    expect(PAYOUT_BATCH_STALL_GRACE_MS).toBe(72 * H);
  });
  it('the body guard pins 0274\'s exact source (md5) and markers; the self-check proves the two changes in the database', () => {
    expect(M0275).toContain("IF md5(src) <> '8a396c20563381b0af7aac24f6704a29'");
    expect(M0275).toContain('re-derive 275.2 by hand');
    expect(M0275).toContain('OR replace(replace(old_src, old_line, new_line), anchor, block || anchor) IS DISTINCT FROM new_src THEN');
  });
  it('no GRANT, no REVOKE, no CHECK, no ALTER TABLE, no trigger created, one function re-created; 0273\'s batch trigger untouched', () => {
    const code = M0275.split('\n').filter((l) => !l.trimStart().startsWith('--')).join('\n');
    expect(code).not.toMatch(/\bGRANT\b|\bREVOKE\b|ADD CONSTRAINT|ALTER TABLE|CREATE TRIGGER/);
    expect(code).not.toContain('CREATE OR REPLACE FUNCTION assert_payout_batch_moves');
    expect((code.match(/CREATE OR REPLACE FUNCTION/g) ?? []).length).toBe(1);
  });
  it('the code\'s SQL says the same: the kv_relay claim and the kv_app release carry every never-sent term and the same grace', () => {
    const claim = methodSrc(REPO_SRC, 'findStalledForRelease');
    const rel = methodSrc(REPO_SRC, 'releaseStalled');
    for (const t of NEVER_SENT_TERMS) expect([t, claim.includes(`p.${t}`), rel.includes(t)]).toEqual([t, true, true]);
    expect(claim).toContain(`AND now() > b.execute_at + ${GRACE_SQL}`);
    expect(rel).toContain(`AND b.execute_at IS NOT NULL AND now() > b.execute_at + ${GRACE_SQL})`);
    expect(claim).toContain("b.status IN ('approved', 'executing')");
    expect(rel).toContain("b.status IN ('approved', 'executing')");
    expect(claim).not.toMatch(/FOR UPDATE|UPDATE /);
    expect(rel.replace(/\s+/g, ' ')).toContain('UPDATE payouts SET batch_id=NULL, updated_at=now() WHERE tenant_id=$1 AND batch_id=$2 AND id = ANY($3::uuid[]) AND status=\'queued\'');
  });
});

describe('PC-56 FOLLOW-18 · (3) the rule lives in payout-batch.state.ts', () => {
  const clean: PayoutSendMarks = { status: 'queued', autoAttempts: 0, gatewayPayoutId: null, failureCode: null, failureReason: null, nextRetryAt: null };
  const marks: Array<[string, Partial<PayoutSendMarks>]> = [
    ['an attempt', { autoAttempts: 1 }], ['a provider reference', { gatewayPayoutId: 'pout_1' }], ['a failure code', { failureCode: 'gateway_timeout' }],
    ['a failure reason', { failureReason: 'x' }], ['a backoff', { autoAttempts: 1, nextRetryAt: new Date() }], ['a backoff alone (lead: each mark blocks on its own)', { nextRetryAt: new Date() }],
    ['processing', { status: 'processing' }], ['success', { status: 'success' }], ['failed', { status: 'failed' }],
  ];
  it('never sent: queued with no mark; ANY mark, or any other status, is not', () => {
    expect(neverSent(clean)).toBe(true);
    expect(marks.map(([why, m]) => [why, neverSent({ ...clean, ...m })])).toEqual(marks.map(([why]) => [why, false]));
  });
  const exec = new Date('2026-12-01T12:00:00Z');
  it('stalled: approved / executing, STRICTLY more than 72 h past execute_at on the given clock; every other status, and no execute_at, never', () => {
    for (const st of STALL_RELEASE_BATCH_STATUSES) {
      expect(isStalledBatch(st, exec, new Date(exec.getTime() + 72 * H + 1))).toBe(true);
      expect(isStalledBatch(st, exec, new Date(exec.getTime() + 72 * H))).toBe(false);
      expect(isStalledBatch(st, exec, new Date(exec.getTime() + 71 * H))).toBe(false);
      expect(isStalledBatch(st, null, new Date('2030-01-01'))).toBe(false);
    }
    expect([...STALL_RELEASE_BATCH_STATUSES]).toEqual(['approved', 'executing']);
    const others = PAYOUT_BATCH_STATUSES.filter((s) => !STALL_RELEASE_BATCH_STATUSES.includes(s));
    const late = new Date(exec.getTime() + 30 * 24 * H);
    expect(others.map((s) => [s, isStalledBatch(s, exec, late)])).toEqual(others.map((s) => [s, false]));
  });
  it('the step: release only a never-sent payout of a stalled batch', () => {
    const late = new Date(exec.getTime() + 80 * H);
    expect(stallReleaseFor({ status: 'approved', executeAt: exec }, clean, late)).toBe('release');
    expect(stallReleaseFor({ status: 'executing', executeAt: exec }, clean, late)).toBe('release');
    expect(stallReleaseFor({ status: 'approved', executeAt: exec }, clean, new Date(exec.getTime() + 10 * H))).toBeNull();
    for (const [why, m] of marks) expect([why, stallReleaseFor({ status: 'approved', executeAt: exec }, { ...clean, ...m }, late)]).toEqual([why, null]);
    for (const st of ['pending_approval', 'executed', 'failed', 'open'] as PayoutBatchStatus[]) expect([st, stallReleaseFor({ status: st, executeAt: exec }, clean, late)]).toEqual([st, null]);
  });
});

describe('PC-56 FOLLOW-18 · (4) the clock reads its flag FIRST', () => {
  const flagsOf = (on: boolean) => ({ isEnabled: jest.fn(async () => on) });
  it('OFF → no connection, no claim, no release; switchedOff', async () => {
    const pool = { connect: jest.fn() };
    const repo = { findStalledForRelease: jest.fn() };
    const svc = { release: jest.fn() };
    const flags = flagsOf(false);
    const batches = { closeFinished: jest.fn() };   // PC-56 FOLLOW-25 C-3: the existing close, handed in
    const r = await new PayoutBatchStallReleaseJob(pool as never, repo as never, svc as never, flags as never, batches as never).run();
    expect(r).toEqual({ switchedOff: true, batches: 0, released: 0, unchanged: 0, failed: 0, closed: 0, failures: [] });
    expect(batches.closeFinished).not.toHaveBeenCalled();
    expect(flags.isEnabled).toHaveBeenCalledWith('payout_batch_stall_release');
    expect(pool.connect).not.toHaveBeenCalled();
    expect(repo.findStalledForRelease).not.toHaveBeenCalled();
    expect(svc.release).not.toHaveBeenCalled();
  });
  it('ON → one kv_relay claim in its own tx, then each batch in its own tenant; a failure never stops another, and is reported by name', async () => {
    const q: string[] = [];
    const client = { query: jest.fn(async (sql: string) => { q.push(sql); return { rows: [] }; }), release: jest.fn() };
    const pool = { connect: jest.fn(async () => client) };
    const repo = { findStalledForRelease: jest.fn(async () => [{ id: 'b1', tenantId: 't1' }, { id: 'b2', tenantId: 't2' }, { id: 'b3', tenantId: 't1' }]) };
    const svc = { release: jest.fn(async (_t: string, id: string) => {
      if (id === 'b2') throw new Error('payout p: … — PAYOUT_IMMUTABLE_FIELD (0260, 0268)');
      return id === 'b1' ? { batchId: 'b1', released: ['p1', 'p2'] } : null;
    }) };
    // PC-56 FOLLOW-25 C-3: then the existing close, for exactly the batch released from (b1), on the same pool
    const batches = { closeFinished: jest.fn(async () => ({ examined: 1, closed: 1, left: {} })) };
    const r = await new PayoutBatchStallReleaseJob(pool as never, repo as never, svc as never, flagsOf(true) as never, batches as never).run();
    expect(r).toEqual({ switchedOff: false, batches: 1, released: 2, unchanged: 1, failed: 1, closed: 1, failures: [{ batchId: 'b2', message: 'payout p: … — PAYOUT_IMMUTABLE_FIELD (0260, 0268)' }] });
    expect(batches.closeFinished.mock.calls).toEqual([[pool, 1, ['b1']]]);
    expect(q).toEqual(['BEGIN', 'COMMIT']);
    expect(svc.release.mock.calls).toEqual([['t1', 'b1'], ['t2', 'b2'], ['t1', 'b3']]);
    expect(client.release).toHaveBeenCalledTimes(1);
  });
});

describe('PC-56 FOLLOW-18 · (5) the service: lock → items → release only the never-sent → audit per payout → notify the maker', () => {
  const exec = new Date('2026-12-01T19:00:00Z');   // 00:30 IST on 02 Dec: the India day
  const row = (o: Partial<{ status: PayoutBatchStatus; executeAt: Date | null; dbNow: Date }> = {}) => ({
    id: 'b1', tenantId: 't1', batchType: 'settlement', status: o.status ?? 'approved', itemsTotalMinor: 0n, totalMinor: 0n, count: 3,
    preparedBy: 'maker1', preparedAt: null, decidedBy: 'checker1', decidedAt: null, decisionNote: null, cutOffAt: exec,
    executeAt: o.executeAt === undefined ? exec : o.executeAt, checkerThresholdMinor: null, preflight: null, createdAt: exec,
    dbNow: o.dbNow ?? new Date(exec.getTime() + 80 * H),
  });
  const item = (id: string, o: Partial<PayoutSendMarks> = {}) => ({ id, status: 'queued', autoAttempts: 0, gatewayPayoutId: null, failureCode: null, failureReason: null, nextRetryAt: null, ...o });
  const build = (r: ReturnType<typeof row> | null, items = [item('p1'), item('p2', { gatewayPayoutId: 'pout_x' }), item('p3', { autoAttempts: 2 }), item('p4')]) => {
    const order: string[] = [];
    const repo = {
      lockForStallRelease: jest.fn(async () => { order.push('lock'); return r; }),
      queuedItemsForUpdate: jest.fn(async () => { order.push('items'); return items; }),
      releaseStalled: jest.fn(async (_tx: unknown, _t: string, _b: string, ids: string[]) => { order.push('release'); return ids; }),
    };
    const audit = { write: jest.fn(async () => { order.push('audit'); }) };
    const outbox = { write: jest.fn(async () => { order.push('outbox'); }) };
    const uow = { run: jest.fn(async (_t: string, fn: (tx: unknown) => unknown, opts: unknown) => { order.push(`uow:${JSON.stringify(opts)}`); return fn({}); }) };
    return { order, repo, audit, outbox, svc: new PayoutBatchStallReleaseService(uow as never, repo as never, audit as never, outbox as never) };
  };

  it('a stalled batch: ONLY the never-sent payouts are handed to the release; one audit row each (system); one outbox event to the maker; ONE tenant tx', async () => {
    const b = build(row());
    expect(await b.svc.release('t1', 'b1')).toEqual({ batchId: 'b1', released: ['p1', 'p4'] });
    expect(b.order).toEqual(['uow:{"userId":"system"}', 'lock', 'items', 'release', 'audit', 'audit', 'outbox']);
    expect(b.repo.releaseStalled).toHaveBeenCalledWith({}, 't1', 'b1', ['p1', 'p4']);
    expect(b.audit.write).toHaveBeenNthCalledWith(1, {}, expect.objectContaining({
      tenantId: 't1', actorUserId: 'system', action: 'payout.batch_item_released', entityType: 'payout', entityId: 'p1',
      oldValue: { status: 'queued', batchId: 'b1', batchStatus: 'approved' },
      newValue: { status: 'queued', batchId: null, executeAt: exec.toISOString(), graceHours: 72 } }));
    expect(b.outbox.write).toHaveBeenCalledWith({}, { tenantId: 't1', aggregateType: 'payout_batch', aggregateId: 'b1', eventType: PAYOUT_BATCH_ITEMS_RELEASED_EVENT,
      payload: { v: 1, batchId: 'b1', batchType: 'settlement', makerUserId: 'maker1', payoutCount: 2, executeOn: '02/12/2026', releasedByRole: 'system' } });
    const payload = (b.outbox.write.mock.calls[0] as unknown[])[1] as { payload: Record<string, unknown> };
    expect(Object.keys(payload.payload).join(',')).not.toMatch(/amount|minor/i);
  });

  for (const [why, r] of [
    ['gone (or another tenant\'s: RLS)', null],
    ['not yet past the grace (71 h)', row({ dbNow: new Date(exec.getTime() + 71 * H) })],
    ['exactly at the grace', row({ dbNow: new Date(exec.getTime() + 72 * H) })],
    ['executed (closed: history)', row({ status: 'executed' })],
    ['pending_approval (a draft: its own rules)', row({ status: 'pending_approval' })],
    ['without an execute_at', row({ executeAt: null })],
  ] as const) {
    it(`${why} → null, and nothing is locked beyond the batch, nothing written`, async () => {
      const b = build(r as never);
      expect(await b.svc.release('t1', 'b1')).toBeNull();
      expect(b.order).toEqual(['uow:{"userId":"system"}', 'lock']);
    });
  }

  it('a stalled batch whose queued payouts were all sent before (attempt / provider ref / failure / backoff) → null: no release, no audit, no notice', async () => {
    const b = build(row(), [item('p2', { gatewayPayoutId: 'pout_x' }), item('p3', { autoAttempts: 1 }), item('p5', { failureCode: 'gateway_timeout' }), item('p6', { autoAttempts: 1, nextRetryAt: new Date() })]);
    expect(await b.svc.release('t1', 'b1')).toBeNull();
    expect(b.order).toEqual(['uow:{"userId":"system"}', 'lock', 'items']);
  });

  it('the guarded UPDATE finds nothing any more (claimed or closed in between) → null: no audit, no notice', async () => {
    const b = build(row());
    b.repo.releaseStalled.mockImplementationOnce(async () => { b.order.push('release'); return []; });
    expect(await b.svc.release('t1', 'b1')).toBeNull();
    expect(b.order).toEqual(['uow:{"userId":"system"}', 'lock', 'items', 'release']);
  });
});

describe('PC-56 FOLLOW-18 · (6) "never sent" stands on P2: the provider is called from ONE place, on payouts the claim committed first', () => {
  const walk = (dir: string): string[] => readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) return f === '__tests__' || f === 'node_modules' ? [] : walk(p);
    return /\.ts$/.test(f) && !/\.spec\.ts$/.test(f) ? [p] : [];
  });
  const files = walk(resolve(REPO, 'apps/api/src'));
  /** The source without its comment lines (a comment that NAMES the call is not a call). */
  const code = (f: string) => readFileSync(f, 'utf8').split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');
  it('PayoutService.execute has exactly one caller — PayoutExecutionJob.run, after claimQueued\'s own committed transaction', () => {
    const callers = files.flatMap((f) => (code(f).match(/\bpayouts\.execute\(/g) ?? []).map(() => f.slice(REPO.length + 1)));
    expect(callers).toEqual(['apps/api/src/modules/payments/jobs/payout-execution.job.ts']);
    const job = read('apps/api/src/modules/payments/jobs/payout-execution.job.ts');
    expect(job.indexOf("await client.query('COMMIT')")).toBeGreaterThan(job.indexOf('claimQueued('));
    expect(job.indexOf('this.payouts.execute(')).toBeGreaterThan(job.indexOf("await client.query('COMMIT')"));
  });
  it('the gateway\'s createPayout is called only inside PayoutService.execute', () => {
    const callers = files.flatMap((f) => (code(f).match(/gateway\.createPayout\(/g) ?? []).map(() => f.slice(REPO.length + 1)));
    expect(callers).toEqual(['apps/api/src/modules/payments/services/payout.service.ts']);
  });
});

describe('PC-56 FOLLOW-18 · (7) the notice reaches the maker, in en / hi / gu', () => {
  const backfill = SEED_NOTICES.indexOf('-- NOTE (TENANT-6d-1): the block above sits BEFORE this backfill on purpose.');
  const above = SEED_NOTICES.slice(0, backfill);
  it('a map row: payments.payout_batch_items_released → payout.batch_items_released, recipient makerUserId', () => {
    expect(NOTIFICATION_EVENT_MAP.filter((r) => r.outboxType === PAYOUT_BATCH_ITEMS_RELEASED_EVENT))
      .toEqual([{ outboxType: 'payments.payout_batch_items_released', eventCode: 'payout.batch_items_released', recipientKeys: ['makerUserId'] }]);
  });
  it('a catalogue row in 0275 and in seed core/0007 (above the backfill)', () => {
    const cat = /\('payout\.batch_items_released',\s*'[^']+',\s*'important',\s*'\["push","inapp"\]',\s*true,\s*false\)/;
    expect(M0275).toMatch(cat);
    expect(above).toMatch(cat);
  });
  it('push + in-app × en / hi / gu, active, above the backfill; the copy uses exactly executeOn and payoutCount, no amount', () => {
    const rows = [...above.matchAll(/\('payout\.batch_items_released','(push|inapp)','([a-z]{2})',NULL,'([^\n]*)',NULL,(true|false)\)/g)];
    expect(rows.map((m) => `${m[1]}/${m[2]}/${m[4]}`).sort()).toEqual(['inapp/en/true', 'inapp/gu/true', 'inapp/hi/true', 'push/en/true', 'push/gu/true', 'push/hi/true']);
    for (const m of rows) {
      const vars = [...new Set([...m[3].matchAll(/\{\{\s*([a-zA-Z]+)\s*\}\}/g)].map((x) => x[1]))].sort();
      expect([m[1], m[2], vars]).toEqual([m[1], m[2], ['executeOn', 'payoutCount']]);
      expect(m[3]).not.toMatch(/amount|₹|Minor/i);
    }
    expect(above).toContain("('payout.batch_items_released','executeOn',");
    expect(above).toContain("('payout.batch_items_released','payoutCount',");
  });
});

describe('PC-56 FOLLOW-18 · (8) the clock is in SCHEDULED_JOB_REGISTRY at the table\'s cadence', () => {
  const env = { ...process.env };
  let app: INestApplication | undefined;
  beforeAll(() => {
    process.env.NODE_ENV = process.env.NODE_ENV || 'test';
    process.env.JWT_ACCESS_SECRET = process.env.JWT_ACCESS_SECRET || fresh();
    process.env.AUTH_HASH_PEPPER = process.env.AUTH_HASH_PEPPER || fresh();
    process.env.SHARD_COUNT = process.env.SHARD_COUNT || '1';
    process.env.DATABASE_URL = process.env.DATABASE_URL || 'postgres://127.0.0.1:1/follow18_never_dialled';
  });
  afterAll(async () => { await app?.close().catch(() => undefined); process.env = env; });

  it('PaymentsModule registers payout-batch-stall-release (every 60 minutes)', async () => {
    const { AppModule } = await import('../app.module');
    const { PaymentsModule } = await import('../modules/payments/payments.module');
    app = await NestFactory.create(AppModule, { logger: false, abortOnError: false });
    const jobs = app.get<ScheduledJobRegistry>(SCHEDULED_JOB_REGISTRY, { strict: false });
    if (!new Set(jobs.list().map((j) => j.name)).has(PAYOUT_BATCH_STALL_RELEASE_JOB)) app.get(PaymentsModule, { strict: false }).onModuleInit();
    const byName = new Map(jobs.list().map((j) => [j.name, j.intervalMs]));
    expect([PAYOUT_BATCH_STALL_RELEASE_JOB, byName.get(PAYOUT_BATCH_STALL_RELEASE_JOB)]).toEqual(['payout-batch-stall-release', CLOCK_CADENCE_MS['payout-batch-stall-release']]);
    expect(CLOCK_CADENCE_MS['payout-batch-stall-release']).toBe(60 * 60_000);
  }, 120_000);
});
