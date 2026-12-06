// src/__tests__/follow17b-batch-expiry.spec.ts · PC-56 FOLLOW-17b E-1 — AN UNDECIDED BATCH EXPIRES; ITS PAYOUTS WAIT, UNPAID (unit, no database).
//
// The live proofs (a kv_relay login, kv_app under RLS, the real payouts trigger) are follow17b-batch-expiry.integration.spec.ts and the
// release matrix in harden2-payout-gate.integration.spec.ts. Here:
//   (1) the flag `payout_batch_expiry` is seeded OFF in 0274 AND seed core/0009 (platform-wide shape), and the code names it;
//   (2) 0274 widens EXACTLY ONE line of 0268's payouts trigger — the release arm, to ('rejected', 'expired') — and keeps every other line;
//       it grants nothing, widens no CHECK and does not touch 0273's batch trigger;
//   (3) the RULE lives in payout-batch.state.ts (Law 5): only pending_approval past its cut-off expires; approved never;
//   (4) the clock reads its flag FIRST (OFF → no connection, no query); ON it claims, then expires each batch in its own tenant;
//   (5) the service: expire, then release through the REJECT PATH'S OWN SQL, one audit row (system), one outbox event to the maker; a
//       re-run, a decided batch and a not-yet-due batch write nothing;
//   (6) the notice: a map row to the maker, a catalogue row, push + in-app × en / hi / gu, variables really in the payload;
//   (7) the clock is in SCHEDULED_JOB_REGISTRY at the cadence table's interval.
import 'reflect-metadata';
import { readFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { resolve } from 'node:path';
import { NestFactory } from '@nestjs/core';
import type { INestApplication } from '@nestjs/common';
import { SCHEDULED_JOB_REGISTRY, ScheduledJobRegistry } from '../core/jobs/scheduled-job.registry';
import { CLOCK_CADENCE_MS } from '../core/jobs/clock-cadence';
import { PAYOUT_BATCH_STATUSES, expiryStepFor, type PayoutBatchStatus } from '../modules/payments/domain/payout-batch.state';
import { PayoutBatchExpiryJob, PAYOUT_BATCH_EXPIRY_FLAG, PAYOUT_BATCH_EXPIRY_JOB } from '../modules/payments/jobs/payout-batch-expiry.job';
import { PayoutBatchExpiryService, PAYOUT_BATCH_EXPIRED_EVENT, indiaDayDdMmYyyy } from '../modules/payments/services/payout-batch-expiry.service';
import { NOTIFICATION_EVENT_MAP } from '../modules/communication/events/notification-event-map';

const REPO = resolve(__dirname, '../../../..');
const read = (rel: string) => readFileSync(resolve(REPO, rel), 'utf8');
const fresh = () => randomBytes(24).toString('hex');
const M0274 = read('db/migrations/0274_follow17b_undecided_batch_expires.sql');
const M0268 = read('db/migrations/0268_harden2_payout_gate_trusts_no_one.sql');
const SEED_FLAGS = read('db/seeds/core/0009_feature_flags.sql');
const SEED_NOTICES = read('db/seeds/core/0007_notification_events_templates.sql');
const REPO_SRC = read('apps/api/src/modules/payments/repositories/payout-batch.repository.ts');

/** The VALUES rows for `key` (a line that STARTS with `('key',`), each reduced to `is_enabled, rollout_pct, rules`. */
function rowsOf(sql: string, key: string): string[][] {
  return sql.split('\n').filter((l) => l.trimStart().startsWith(`('${key}',`)).map((line) => {
    const m = /,\s*(true|false)\s*,\s*(\d+)\s*,\s*'([^']*)'\s*\)\s*,?\s*$/.exec(line);
    return m ? [m[1], m[2], m[3]] : ['UNPARSED'];
  });
}
/** The function body a migration writes for assert_payout_batch_approved(), from CREATE to its closing `$$;`. */
function bodyIn(sql: string): string {
  const from = sql.indexOf('\nCREATE OR REPLACE FUNCTION assert_payout_batch_approved()') + 1;   // the statement, not a comment naming it
  return sql.slice(from, sql.indexOf('\n$$;', from) + 4);
}
/** A method's source in the repository (from its name to the next method). */
function methodSrc(src: string, name: string): string {
  const from = src.indexOf(`  async ${name}(`);
  const next = src.indexOf('\n  async ', from + 10);
  return src.slice(from, next < 0 ? undefined : next);
}

describe('PC-56 FOLLOW-17b · (1) the flag is seeded OFF', () => {
  it('payout_batch_expiry: OFF (is_enabled false, rollout 100, no rules) in 0274 and in seed core/0009 — exactly one row each', () => {
    expect(rowsOf(M0274, 'payout_batch_expiry')).toEqual([['false', '100', '{}']]);
    expect(rowsOf(SEED_FLAGS, 'payout_batch_expiry')).toEqual([['false', '100', '{}']]);
    expect(M0274).toContain("IF NOT EXISTS (SELECT 1 FROM feature_flags WHERE key = 'payout_batch_expiry' AND is_enabled = false) THEN");
    expect(PAYOUT_BATCH_EXPIRY_FLAG).toBe('payout_batch_expiry');
  });
});

describe('PC-56 FOLLOW-17b · (2) 0274 changes ONE line of the payouts trigger — the release from an expired batch — and nothing else', () => {
  const OLD = "      IF NOT (COALESCE(attach_to = 'pending_approval' AND attach_tenant = NEW.tenant_id, false) OR COALESCE(release_from = 'rejected', false)) THEN";
  const NEW = "      IF NOT (COALESCE(attach_to = 'pending_approval' AND attach_tenant = NEW.tenant_id, false) OR COALESCE(release_from IN ('rejected', 'expired'), false)) THEN   -- 0274 (FOLLOW-17b): an expired batch releases as a rejected one does";
  it('the new body is 0268\'s body with exactly that line replaced (line for line, every other line verbatim)', () => {
    const before = bodyIn(M0268).split('\n');
    const after = bodyIn(M0274).split('\n');
    expect(after.length).toBe(before.length);
    const diff = before.map((l, i) => [i, l, after[i]] as const).filter(([, a, b]) => a !== b);
    expect(diff).toEqual([[before.indexOf(OLD), OLD, NEW]]);
  });
  it('the release admits rejected and expired ONLY — approved, executing, executed, failed, open, pending_approval, returned stay refused', () => {
    const arm = /COALESCE\(release_from IN \(([^)]*)\), false\)/.exec(bodyIn(M0274));
    expect(arm?.[1]).toBe("'rejected', 'expired'");
  });
  it('the body guard pins 0268\'s exact source (md5) and markers; the self-check proves the one-line replacement in the database', () => {
    expect(M0274).toContain("IF md5(src) <> 'feaa2b29fd1b55149b95775d3fd36121'");
    expect(M0274).toContain("re-derive 274.2 by hand");
    expect(M0274).toContain('OR replace(old_src, old_line, new_line) IS DISTINCT FROM new_src THEN');
  });
  it('no GRANT, no REVOKE, no CHECK, no ALTER TABLE, and 0273\'s batch trigger is not re-created', () => {
    const code = M0274.split('\n').filter((l) => !l.trimStart().startsWith('--')).join('\n');
    expect(code).not.toMatch(/\bGRANT\b|\bREVOKE\b|ADD CONSTRAINT|ALTER TABLE|CREATE TRIGGER/);
    expect(code).not.toContain('CREATE OR REPLACE FUNCTION assert_payout_batch_moves');
    expect((code.match(/CREATE OR REPLACE FUNCTION/g) ?? []).length).toBe(1);
  });
});

describe('PC-56 FOLLOW-17b · (3) the expiry rule lives in payout-batch.state.ts', () => {
  const cut = new Date('2026-12-06T12:00:00Z');
  it('pending_approval at or past its cut-off → expired; a millisecond before → null; no cut-off → null', () => {
    expect(expiryStepFor('pending_approval', cut, cut)).toBe('expired');
    expect(expiryStepFor('pending_approval', cut, new Date(cut.getTime() + 60_000))).toBe('expired');
    expect(expiryStepFor('pending_approval', cut, new Date(cut.getTime() - 1))).toBeNull();
    expect(expiryStepFor('pending_approval', null, new Date('2030-01-01'))).toBeNull();
  });
  it('every other status → null, approved above all (a signed batch is the executor\'s), however late', () => {
    const late = new Date(cut.getTime() + 30 * 86_400_000);
    const others = PAYOUT_BATCH_STATUSES.filter((s) => s !== 'pending_approval');
    expect(others.map((s) => [s, expiryStepFor(s as PayoutBatchStatus, cut, late)])).toEqual(others.map((s) => [s, null]));
  });
  it('the claim SQL and the expiry UPDATE say the same thing on the database clock: pending_approval, cut-off passed', () => {
    const claim = methodSrc(REPO_SRC, 'findDueForExpiry');
    // the cut-off predicate ENDS at now(): nothing not yet due (an interval added to now()) is a candidate
    expect(claim).toMatch(/WHERE status = 'pending_approval' AND tenant_id IS NOT NULL AND cut_off_at IS NOT NULL AND cut_off_at <= now\(\)\s*\n\s*ORDER BY cut_off_at ASC, id ASC LIMIT \$1`/);
    expect(claim).not.toMatch(/FOR UPDATE|UPDATE |approved/);
    const upd = methodSrc(REPO_SRC, 'expirePending');
    expect(upd).toContain(`UPDATE payout_batches SET status='expired', updated_at=now()`);
    expect(upd).toContain("AND status='pending_approval' AND cut_off_at IS NOT NULL AND cut_off_at <= now()`, [id, tenantId]);");
  });
});

describe('PC-56 FOLLOW-17b · (4) the clock reads its flag FIRST', () => {
  const flagsOf = (on: boolean) => ({ isEnabled: jest.fn(async () => on) });
  it('OFF → no connection, no claim, no expiry; switchedOff', async () => {
    const pool = { connect: jest.fn() };
    const repo = { findDueForExpiry: jest.fn() };
    const svc = { expire: jest.fn() };
    const flags = flagsOf(false);
    const r = await new PayoutBatchExpiryJob(pool as never, repo as never, svc as never, flags as never).run();
    expect(r).toEqual({ switchedOff: true, expired: 0, released: 0, unchanged: 0, failed: 0 });
    expect(flags.isEnabled).toHaveBeenCalledWith('payout_batch_expiry');
    expect(pool.connect).not.toHaveBeenCalled();
    expect(repo.findDueForExpiry).not.toHaveBeenCalled();
    expect(svc.expire).not.toHaveBeenCalled();
  });
  it('ON → one kv_relay claim in its own tx, then each batch expired in its own tenant; one failure never stops another', async () => {
    const q: string[] = [];
    const client = { query: jest.fn(async (sql: string) => { q.push(sql); return { rows: [] }; }), release: jest.fn() };
    const pool = { connect: jest.fn(async () => client) };
    const repo = { findDueForExpiry: jest.fn(async () => [{ id: 'b1', tenantId: 't1' }, { id: 'b2', tenantId: 't2' }, { id: 'b3', tenantId: 't1' }]) };
    const svc = { expire: jest.fn(async (_t: string, id: string) => {
      if (id === 'b2') throw new Error('boom');
      return id === 'b1' ? { batchId: 'b1', releasedClaims: 3 } : null;
    }) };
    const r = await new PayoutBatchExpiryJob(pool as never, repo as never, svc as never, flagsOf(true) as never).run();
    expect(r).toEqual({ switchedOff: false, expired: 1, released: 3, unchanged: 1, failed: 1 });
    expect(q).toEqual(['BEGIN', 'COMMIT']);
    expect(svc.expire.mock.calls).toEqual([['t1', 'b1'], ['t2', 'b2'], ['t1', 'b3']]);
    expect(client.release).toHaveBeenCalledTimes(1);
  });
});

describe('PC-56 FOLLOW-17b · (5) the service: expire, release through the reject path\'s SQL, audit (system), notify the maker', () => {
  const cut = new Date('2026-12-06T12:00:00Z');
  const exec = new Date('2026-12-06T19:00:00Z');   // 00:30 IST on 07 Dec: the India day
  const row = (o: Partial<{ status: PayoutBatchStatus; cutOffAt: Date | null; dbNow: Date }> = {}) => ({
    id: 'b1', tenantId: 't1', batchType: 'settlement', status: o.status ?? 'pending_approval', itemsTotalMinor: 0n, totalMinor: 0n, count: 2,
    preparedBy: 'maker1', preparedAt: null, decidedBy: null, decidedAt: null, decisionNote: null, cutOffAt: o.cutOffAt === undefined ? cut : o.cutOffAt,
    executeAt: exec, checkerThresholdMinor: null, preflight: null, createdAt: cut, dbNow: o.dbNow ?? new Date(cut.getTime() + 1000),
  });
  const build = (r: ReturnType<typeof row> | null) => {
    const order: string[] = [];
    const repo = {
      lockForExpiry: jest.fn(async () => { order.push('lock'); return r; }),
      expirePending: jest.fn(async () => { order.push('expire'); return true; }),
      releaseClaims: jest.fn(async () => { order.push('release'); return 2; }),
    };
    const audit = { write: jest.fn(async () => { order.push('audit'); }) };
    const outbox = { write: jest.fn(async () => { order.push('outbox'); }) };
    const uow = { run: jest.fn(async (_t: string, fn: (tx: unknown) => unknown, opts: unknown) => { order.push(`uow:${JSON.stringify(opts)}`); return fn({}); }) };
    return { order, repo, audit, outbox, uow, svc: new PayoutBatchExpiryService(uow as never, repo as never, audit as never, outbox as never) };
  };

  it('an overdue pending batch: lock → expire → release (the reject path\'s method) → audit → outbox, in ONE tenant tx as the system', async () => {
    const b = build(row());
    expect(await b.svc.expire('t1', 'b1')).toEqual({ batchId: 'b1', releasedClaims: 2 });
    expect(b.order).toEqual(['uow:{"userId":"system"}', 'lock', 'expire', 'release', 'audit', 'outbox']);
    expect(b.repo.releaseClaims).toHaveBeenCalledWith({}, 't1', 'b1');
    expect(b.audit.write).toHaveBeenCalledWith({}, expect.objectContaining({
      tenantId: 't1', actorUserId: 'system', action: 'payout.batch_expired', entityType: 'payout_batch', entityId: 'b1',
      oldValue: { status: 'pending_approval', preparedBy: 'maker1' },
      newValue: { status: 'expired', batchType: 'settlement', cutOffAt: cut.toISOString(), releasedClaims: 2 } }));
    expect(b.outbox.write).toHaveBeenCalledWith({}, { tenantId: 't1', aggregateType: 'payout_batch', aggregateId: 'b1', eventType: PAYOUT_BATCH_EXPIRED_EVENT,
      payload: { v: 1, batchId: 'b1', batchType: 'settlement', makerUserId: 'maker1', payoutCount: 2, executeOn: '07/12/2026', expiredByRole: 'system' } });
  });

  it('the release IS the reject path\'s: PayoutApprovalService.decide calls the same repository method, whose SQL is unchanged', () => {
    expect(read('apps/api/src/modules/payments/services/payout-approval.service.ts')).toContain(
      "const released = input.decision === 'rejected' ? await this.repo.releaseClaims(tx, tenantId, batchId) : 0;");
    expect(methodSrc(REPO_SRC, 'releaseClaims').replace(/\s+/g, ' ')).toContain(
      "`UPDATE payouts SET batch_id=NULL, updated_at=now() WHERE tenant_id=$1 AND batch_id=$2 AND status='queued'`");
  });

  for (const [why, r] of [
    ['gone (or another tenant\'s: RLS)', null],
    ['already expired (a re-run)', row({ status: 'expired' })],
    ['approved (signed: the executor\'s)', row({ status: 'approved' })],
    ['rejected', row({ status: 'rejected' })],
    ['not yet due (a second before its cut-off)', row({ dbNow: new Date(cut.getTime() - 1000) })],
    ['without a cut-off', row({ cutOffAt: null })],
  ] as const) {
    it(`${why} → null, and nothing is written`, async () => {
      const b = build(r as never);
      expect(await b.svc.expire('t1', 'b1')).toBeNull();
      expect(b.order).toEqual(['uow:{"userId":"system"}', 'lock']);
    });
  }

  it('a batch the guarded UPDATE no longer finds pending (decided in between) → null: no release, no audit, no notice', async () => {
    const b = build(row());
    b.repo.expirePending.mockImplementationOnce(async () => { b.order.push('expire'); return false; });
    expect(await b.svc.expire('t1', 'b1')).toBeNull();
    expect(b.order).toEqual(['uow:{"userId":"system"}', 'lock', 'expire']);
  });

  it('executeOn is the India calendar day, DD/MM/YYYY, whatever the process TZ', () => {
    expect(indiaDayDdMmYyyy(new Date('2026-12-06T18:29:59Z'))).toBe('06/12/2026');
    expect(indiaDayDdMmYyyy(new Date('2026-12-06T18:30:00Z'))).toBe('07/12/2026');
  });
});

describe('PC-56 FOLLOW-17b · (6) the notice reaches the maker, in en / hi / gu', () => {
  const backfill = SEED_NOTICES.indexOf('-- NOTE (TENANT-6d-1): the block above sits BEFORE this backfill on purpose.');
  const above = SEED_NOTICES.slice(0, backfill);
  it('a map row: payments.payout_batch_expired → payout.batch_expired, recipient makerUserId, nobody excluded', () => {
    expect(NOTIFICATION_EVENT_MAP.filter((r) => r.outboxType === PAYOUT_BATCH_EXPIRED_EVENT))
      .toEqual([{ outboxType: 'payments.payout_batch_expired', eventCode: 'payout.batch_expired', recipientKeys: ['makerUserId'] }]);
  });
  it('a catalogue row in 0274 and in seed core/0007 (above the backfill)', () => {
    const cat = /\('payout\.batch_expired',\s*'[^']+',\s*'important',\s*'\["push","inapp"\]',\s*true,\s*false\)/;
    expect(M0274).toMatch(cat);
    expect(above).toMatch(cat);
  });
  it('push + in-app × en / hi / gu, active, above the backfill; the copy uses exactly the payload\'s executeOn and payoutCount, no amount', () => {
    const rows = [...above.matchAll(/\('payout\.batch_expired','(push|inapp)','([a-z]{2})',NULL,'([^\n]*)',NULL,(true|false)\)/g)];
    expect(rows.map((m) => `${m[1]}/${m[2]}/${m[4]}`).sort()).toEqual(['inapp/en/true', 'inapp/gu/true', 'inapp/hi/true', 'push/en/true', 'push/gu/true', 'push/hi/true']);
    for (const m of rows) {
      const vars = [...new Set([...m[3].matchAll(/\{\{\s*([a-zA-Z]+)\s*\}\}/g)].map((x) => x[1]))].sort();
      expect([m[1], m[2], vars]).toEqual([m[1], m[2], ['executeOn', 'payoutCount']]);
      expect(m[3]).not.toMatch(/amount|₹|Minor/i);
    }
    expect(above).toContain("('payout.batch_expired','executeOn',");
    expect(above).toContain("('payout.batch_expired','payoutCount',");
  });
});

describe('PC-56 FOLLOW-17b · (7) the clock is in SCHEDULED_JOB_REGISTRY at the table\'s cadence', () => {
  const env = { ...process.env };
  let app: INestApplication | undefined;
  beforeAll(() => {
    process.env.NODE_ENV = process.env.NODE_ENV || 'test';
    process.env.JWT_ACCESS_SECRET = process.env.JWT_ACCESS_SECRET || fresh();
    process.env.AUTH_HASH_PEPPER = process.env.AUTH_HASH_PEPPER || fresh();
    process.env.SHARD_COUNT = process.env.SHARD_COUNT || '1';
    process.env.DATABASE_URL = process.env.DATABASE_URL || 'postgres://127.0.0.1:1/follow17b_never_dialled';
  });
  afterAll(async () => { await app?.close().catch(() => undefined); process.env = env; });

  it('PaymentsModule registers payout-batch-expiry (every 15 minutes)', async () => {
    const { AppModule } = await import('../app.module');
    const { PaymentsModule } = await import('../modules/payments/payments.module');
    app = await NestFactory.create(AppModule, { logger: false, abortOnError: false });
    const jobs = app.get<ScheduledJobRegistry>(SCHEDULED_JOB_REGISTRY, { strict: false });
    if (!new Set(jobs.list().map((j) => j.name)).has(PAYOUT_BATCH_EXPIRY_JOB)) app.get(PaymentsModule, { strict: false }).onModuleInit();
    const byName = new Map(jobs.list().map((j) => [j.name, j.intervalMs]));
    expect([PAYOUT_BATCH_EXPIRY_JOB, byName.get(PAYOUT_BATCH_EXPIRY_JOB)]).toEqual(['payout-batch-expiry', CLOCK_CADENCE_MS['payout-batch-expiry']]);
    expect(CLOCK_CADENCE_MS['payout-batch-expiry']).toBe(15 * 60_000);
  }, 120_000);
});
