// src/__tests__/follow11-founder-rules.spec.ts · PC-56 FOLLOW-11 — THE RULES THE FOUNDER HANDED OVER, BUILT DARK (unit, no database).
//
// The live proofs (kv_relay / kv_app logins, the real archive script) are follow11-founder-rules.integration.spec.ts. Here:
//   (1) EVERY FLAG THIS WAVE READS IS SEEDED OFF: the two new ones in migration 0269 AND seed core/0009 (platform-wide shape), and
//       `settlement_cycles` in 0144 and seed core/0009.
//   (2) R-1 · the lapse RULE (user-membership.state.ts): the day after → past_due, day 8 → expired, the 7-day constant, renewal in grace,
//       idempotence; the clock reads its flag first (OFF → no connection), and the module registers it at the cadence table's interval.
//   (3) R-2 · the partition guard (db/scripts/lib/partitions.js): the current and previous month are never droppable.
//   (4) R-3 · the cycle domain (closing → pending_close with a reason), the recorded error, and ONE OWNER PER LINE: the nightly job skips a
//       tenant whose cycles are ON and runs exactly as before while they are OFF; the service refuses SETTLEMENT_CYCLES_OFF.
import 'reflect-metadata';
import { readFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { resolve } from 'node:path';
import { createRequire } from 'node:module';
import { NestFactory } from '@nestjs/core';
import type { INestApplication } from '@nestjs/common';
import { SCHEDULED_JOB_REGISTRY, ScheduledJobRegistry } from '../core/jobs/scheduled-job.registry';
import { CLOCK_CADENCE_MS } from '../core/jobs/clock-cadence';
import { MEMBERSHIP_GRACE_DAYS, lapseStepFor, addDaysIso, canTransition as canMembership } from '../modules/memberships/domain/user-membership.state';
import { UserMembership } from '../modules/memberships/domain/user-membership.entity';
import { MembershipRenewalsJob, MEMBERSHIP_AUTO_LAPSE_FLAG, MEMBERSHIP_LAPSE_JOB } from '../modules/memberships/jobs/membership-renewals.job';
import { canTransition as canCycle, returnRefusal, generationErrorOf, approveRefusal } from '../modules/payments/domain/settlement-cycle';
import { SettlementStatementsJob } from '../modules/payments/jobs/settlement-statements.job';
import { SettlementCycleService, SETTLEMENT_CYCLES_FLAG } from '../modules/payments/services/settlement-cycle.service';
import { NOTIFICATION_EVENT_MAP } from '../modules/communication/events/notification-event-map';

const REPO = resolve(__dirname, '../../../..');
const fresh = () => randomBytes(24).toString('hex');
/** db/scripts/lib/partitions.js is plain CommonJS outside this package (no types): loaded through a module-scoped require. */
const P = createRequire(__filename)(resolve(REPO, 'db/scripts/lib/partitions.js'));

/** The VALUES rows for `key` (a line that STARTS with `('key',`), each reduced to `is_enabled, rollout_pct, rules`. */
function rowsOf(sql: string, key: string): string[][] {
  return sql.split('\n').filter((l) => l.trimStart().startsWith(`('${key}',`)).map((line) => {
    const m = /,\s*(true|false)\s*,\s*(\d+)\s*,\s*'([^']*)'\s*\)\s*,?\s*$/.exec(line);
    return m ? [m[1], m[2], m[3]] : ['UNPARSED'];
  });
}

describe('PC-56 FOLLOW-11 · (1) every flag this wave reads is seeded OFF', () => {
  const m0269 = readFileSync(resolve(REPO, 'db/migrations/0269_follow11_founder_rules_dark.sql'), 'utf8');
  const m0144 = readFileSync(resolve(REPO, 'db/migrations/0144_settlement_cycle_close.sql'), 'utf8');
  const seed = readFileSync(resolve(REPO, 'db/seeds/core/0009_feature_flags.sql'), 'utf8');
  for (const key of ['membership_auto_lapse', 'notification_retention']) {
    it(`${key}: OFF (is_enabled false, rollout 100, no rules) in 0269 and in seed core/0009 — exactly one row each`, () => {
      expect([key, 'migration', rowsOf(m0269, key)]).toEqual([key, 'migration', [['false', '100', '{}']]]);
      expect([key, 'seed', rowsOf(seed, key)]).toEqual([key, 'seed', [['false', '100', '{}']]]);
    });
  }
  it('settlement_cycles: OFF in 0144 (its row, never edited) and in seed core/0009; 0269 asserts all three OFF', () => {
    expect(m0144).toMatch(/SELECT 'settlement_cycles',\s*\n\s*'[^\n]*',\s*\n\s*false\s*\nWHERE NOT EXISTS/);
    expect(rowsOf(seed, 'settlement_cycles')).toEqual([['false', '100', '{}']]);
    expect(m0269).toContain("ARRAY['membership_auto_lapse=false', 'notification_retention=false', 'settlement_cycles=false']");
  });
  it('the code constants name exactly these flags', () => {
    expect([MEMBERSHIP_AUTO_LAPSE_FLAG, SETTLEMENT_CYCLES_FLAG]).toEqual(['membership_auto_lapse', 'settlement_cycles']);
    expect(readFileSync(resolve(REPO, 'db/scripts/archive-partitions.js'), 'utf8')).toContain("const NOTIFICATION_RETENTION_FLAG = 'notification_retention';");
  });
});

describe('PC-56 FOLLOW-11 · (2) R-1 · the lapse rule, through the state machine', () => {
  const END = '2026-11-30';
  it('the grace is a named 7-day constant', () => { expect(MEMBERSHIP_GRACE_DAYS).toBe(7); });
  it('active: nothing on the last paid day; past_due the day after; still past_due on day 7 of grace; expired on day 8', () => {
    expect(lapseStepFor('active', END, END)).toBeNull();
    expect(lapseStepFor('active', END, '2026-12-01')).toBe('past_due');
    expect(lapseStepFor('past_due', END, '2026-12-01')).toBeNull();          // idempotent: no second move the same day
    expect(lapseStepFor('past_due', END, addDaysIso(END, 7))).toBeNull();     // 07 Dec: the last day of grace
    expect(lapseStepFor('past_due', END, addDaysIso(END, 8))).toBe('expired');  // 08 Dec: lapsed
  });
  it('a backlog row first met after its grace makes ONE move (active → expired), a legal state-machine edge', () => {
    expect(lapseStepFor('active', END, '2026-12-20')).toBe('expired');
    expect(canMembership('active', 'expired')).toBe(true);
    expect(canMembership('past_due', 'active')).toBe(true);   // the renewal edge, unchanged
  });
  it('cancelled, expired and a membership with no period end are never moved', () => {
    expect(lapseStepFor('cancelled', END, '2027-01-01')).toBeNull();
    expect(lapseStepFor('expired', END, '2027-01-01')).toBeNull();
    expect(lapseStepFor('active', null, '2027-01-01')).toBeNull();
  });
  it('the entity emits ONE event per move (memberships.past_due with the grace end, then memberships.expired); a renewal in grace returns it to active', () => {
    const m = UserMembership.rehydrate({ id: 'm1', tenantId: 't1', userId: 'u1', tierId: 'k1', status: 'active', billingCycle: 'monthly',
      currentPeriodEnd: new Date('2026-11-30T00:00:00Z'), paymentId: null, createdAt: new Date('2026-10-30T00:00:00Z') });
    expect(m.lapse('2026-12-01', END)).toBe('past_due');
    expect(m.lapse('2026-12-01', END)).toBeNull();
    const ev = m.pullEvents();
    expect(ev.map((e) => e.type)).toEqual(['memberships.past_due']);
    expect(ev[0].payload).toMatchObject({ userId: 'u1', graceEndsOn: '07/12/2026', graceDays: 7 });
    m.renew(new Date('2026-12-03T00:00:00Z'));
    expect(m.status).toBe('active');
    const n = UserMembership.rehydrate({ ...m.toProps(), status: 'past_due' });
    expect(n.lapse('2026-12-08', END)).toBe('expired');
    expect(n.pullEvents().map((e) => e.type)).toEqual(['memberships.expired']);
  });
  it('each move maps to ONE member notice (membership.past_due, membership.lapsed), addressed to the member', () => {
    const row = (t: string) => NOTIFICATION_EVENT_MAP.filter((e) => e.outboxType === t).map((e) => [e.eventCode, e.recipientKeys]);
    expect(row('memberships.past_due')).toEqual([['membership.past_due', ['userId']]]);
    expect(row('memberships.expired')).toEqual([['membership.lapsed', ['userId']]]);
  });

  const pool = () => {
    const calls: string[] = [];
    const client = { query: jest.fn(async (sql: string) => { calls.push(sql); return { rows: [] }; }), release: jest.fn() };
    return { calls, pool: { connect: jest.fn(async () => client) } };
  };
  it('the clock: OFF → switched off, no connection, no claim, no move', async () => {
    const p = pool(); const flags = { isEnabled: jest.fn(async () => false) };
    const repo = { findDueForLapse: jest.fn() }; const svc = { lapse: jest.fn() };
    const r = await new MembershipRenewalsJob(p.pool as never, repo as never, svc as never, flags as never).run(new Date('2026-12-08T10:00:00Z'));
    expect(r).toEqual({ switchedOff: true, pastDue: 0, lapsed: 0, unchanged: 0, failed: 0 });
    expect(flags.isEnabled).toHaveBeenCalledWith('membership_auto_lapse');
    expect([p.pool.connect.mock.calls.length, repo.findDueForLapse.mock.calls.length, svc.lapse.mock.calls.length]).toEqual([0, 0, 0]);
  });
  it('the clock: ON → one claim for today (UTC) with the 7-day grace, each row through UserMembershipService.lapse', async () => {
    const p = pool(); const flags = { isEnabled: jest.fn(async () => true) };
    const repo = { findDueForLapse: jest.fn(async () => [{ id: 'm1', tenantId: 't1' }, { id: 'm2', tenantId: 't2' }, { id: 'm3', tenantId: 't1' }]) };
    const svc = { lapse: jest.fn().mockResolvedValueOnce('past_due').mockResolvedValueOnce('expired').mockResolvedValueOnce(null) };
    const r = await new MembershipRenewalsJob(p.pool as never, repo as never, svc as never, flags as never).run(new Date('2026-12-08T10:00:00Z'));
    expect(r).toEqual({ switchedOff: false, pastDue: 1, lapsed: 1, unchanged: 1, failed: 0 });
    expect(p.calls).toEqual(['BEGIN', 'COMMIT']);
    expect((repo.findDueForLapse.mock.calls[0] as unknown[]).slice(1)).toEqual(['2026-12-08', 7, 200]);
    expect(svc.lapse.mock.calls).toEqual([['t1', 'm1', '2026-12-08'], ['t2', 'm2', '2026-12-08'], ['t1', 'm3', '2026-12-08']]);
  });
});

describe('PC-56 FOLLOW-11 · (3) R-2 · the current and previous month are never droppable', () => {
  const now = new Date('2026-12-06T10:00:00Z');
  const part = (y: number, m: number) => {
    const from = new Date(Date.UTC(y, m - 1, 1)).toISOString().slice(0, 10);
    const to = new Date(Date.UTC(y, m, 1)).toISOString().slice(0, 10);
    return { child: `notifications_${y}_${String(m).padStart(2, '0')}`, bound: `FOR VALUES FROM ('${from}') TO ('${to}')` };
  };
  const parts = [part(2026, 12), part(2026, 11), part(2026, 10), part(2026, 6), part(2026, 5), part(2026, 4), { child: 'notifications_default', bound: 'DEFAULT' }];
  it('retain 6: exactly the months whose upper bound is on or before 1 June 2026 — oldest first; DEFAULT never', () => {
    expect(P.retentionDropCandidates(parts, 6, now)).toEqual({ drop: [
      { child: 'notifications_2026_04', from: '2026-04-01', to: '2026-05-01' },
      { child: 'notifications_2026_05', from: '2026-05-01', to: '2026-06-01' }], protectedCold: [] });
  });
  it('retain 0: the arithmetic would take the previous month — the guard refuses it and names it; the current month is never cold', () => {
    const r = P.retentionDropCandidates(parts, 0, now);
    expect(r.drop.map((d: { child: string }) => d.child)).toEqual(['notifications_2026_04', 'notifications_2026_05', 'notifications_2026_06', 'notifications_2026_10']);
    expect(r.protectedCold.map((d: { child: string }) => d.child)).toEqual(['notifications_2026_11']);
  });
  it('isProtectedMonth: current and previous month (and anything later, or unknown) are protected; two months back is not', () => {
    expect([P.isProtectedMonth('2026-12-01', now), P.isProtectedMonth('2026-11-01', now), P.isProtectedMonth('2027-01-01', now), P.isProtectedMonth(null, now)])
      .toEqual([true, true, true, true]);
    expect(P.isProtectedMonth('2026-10-01', now)).toBe(false);
  });
  it('a nonsense retention is refused, never read as zero', () => {
    expect(() => P.retentionDropCandidates(parts, Number.NaN, now)).toThrow(/whole number/);
    expect(() => P.retentionDropCandidates(parts, -1, now)).toThrow(/whole number/);
  });
  it('the archive script never deletes a row, and the worker job no longer tries to', () => {
    const script = readFileSync(resolve(REPO, 'db/scripts/archive-partitions.js'), 'utf8');
    expect(script).not.toMatch(/DELETE\s+FROM/i);
    // the guard is asked AGAIN for each candidate right before its DROP (a candidate list is never trusted on its own)
    expect(script).toMatch(/for \(const c of drop\) \{[^}]*if \(isProtectedMonth\(c\.from, now\)\) throw [^\n]*\n[^}]*DROP TABLE IF EXISTS \$\{c\.child\}/);
    const job = readFileSync(resolve(REPO, 'apps/worker/src/jobs/retention-enforcer.job.ts'), 'utf8');
    expect(job).toContain("export const PARTITION_DROP_RETENTION = Object.freeze(['notifications']);");
    expect(job).toContain("reason: 'partition_drop'");
  });
});

describe('PC-56 FOLLOW-11 · (4) R-3 · settlement cycles: no dead end, one owner per line', () => {
  const cyc = (over: Record<string, unknown> = {}) => ({ id: 'c1', status: 'closing' as const, periodStart: '2026-11-01', periodEnd: '2026-11-15',
    requestedBy: 'u1', sellersExpected: 3, statementsGenerated: 1, ...over });
  it('closing may return to pending_close (never to open); closed stays terminal', () => {
    expect(canCycle('closing', 'pending_close')).toBe(true);
    expect(canCycle('closing', 'open')).toBe(false);
    expect(canCycle('closed', 'pending_close')).toBe(false);
  });
  it('a return needs a closing cycle and a reason at the note floor; the re-approval needs a different person than the returner', () => {
    expect(returnRefusal(cyc({ status: 'open' }), 'x'.repeat(30))).toBe('SETTLEMENT_CYCLE_NOT_CLOSING');
    expect(returnRefusal(cyc(), 'too short')).toBe('SETTLEMENT_CYCLE_NOTE_TOO_SHORT');
    expect(returnRefusal(cyc(), 'one seller statement kept failing — re-approve')).toBeNull();
    expect(approveRefusal(cyc({ status: 'pending_close', requestedBy: 'returner' }), 'returner')).toBe('SETTLEMENT_CYCLE_CHECKER_IS_REQUESTER');
  });
  it('the recorded error is a code and counts — or the stall — and a clean pass clears it', () => {
    expect(generationErrorOf({ sellersVisited: 50, failed: 2, firstFailureCode: 'NO_SETTLEMENT_LINES', completable: false }))
      .toBe('2 of 50 seller statement(s) failed (first: NO_SETTLEMENT_LINES)');
    expect(generationErrorOf({ sellersVisited: 0, failed: 0, firstFailureCode: null, completable: false })).toMatch(/^SETTLEMENT_CYCLE_STALLED/);
    expect(generationErrorOf({ sellersVisited: 50, failed: 0, firstFailureCode: null, completable: false })).toBeNull();
    expect(generationErrorOf({ sellersVisited: 3, failed: 0, firstFailureCode: null, completable: true })).toBeNull();
  });

  const sellers = [{ tenantId: 'tOn', sellerUserId: 's1' }, { tenantId: 'tOff', sellerUserId: 's2' }, { tenantId: 'tOn', sellerUserId: 's3' }];
  const ok = (s: string) => ({ id: `st-${s}`, statementNo: `N-${s}`, sellerUserId: s, periodStart: '2026-07-09', periodEnd: '2026-07-10',
    grossMinor: '1000', commissionMinor: '100', taxMinor: '50', netMinor: '850', pdfMediaId: null, createdAt: new Date() });
  const pool = { connect: jest.fn(async () => ({ query: jest.fn(async () => ({ rows: [] })), release: jest.fn() })) };
  it('NEVER BOTH: the nightly job skips every seller of a tenant whose cycles are ON (asked once per tenant), and statements the rest', async () => {
    const lines = { findSellersWithOpenLines: jest.fn(async () => sellers) };
    const statements = { generate: jest.fn(async (_t: string, s: string) => ok(s)) };
    const owned = jest.fn(async (t: string) => t === 'tOn');
    const r = await new SettlementStatementsJob(pool as never, lines as never, statements as never, owned).run('2026-07-09', '2026-07-10');
    expect(r).toEqual({ generated: 1, skipped: 2, failed: 0 });
    expect(statements.generate.mock.calls.map((c) => [c[0], c[1]])).toEqual([['tOff', 's2']]);
    expect(owned.mock.calls).toEqual([['tOn'], ['tOff']]);
  });
  it('OFF everywhere (as seeded): the nightly run is exactly the pre-FOLLOW-11 one', async () => {
    const lines = { findSellersWithOpenLines: jest.fn(async () => sellers) };
    const statements = { generate: jest.fn(async (_t: string, s: string) => ok(s)) };
    const r = await new SettlementStatementsJob(pool as never, lines as never, statements as never, async () => false).run('2026-07-09', '2026-07-10');
    expect(r).toEqual({ generated: 3, skipped: 0, failed: 0 });
  });
  it('the service refuses SETTLEMENT_CYCLES_OFF before touching anything, for request, decide, generate and return', async () => {
    const flags = { isEnabled: jest.fn(async () => false) };
    const repo = new Proxy({}, { get: () => () => { throw new Error('the repository must not be reached while OFF'); } });
    const uow = { run: jest.fn() };
    const svc = new SettlementCycleService(uow as never, { inc: jest.fn() } as never, {} as never, repo as never, {} as never, flags as never);
    for (const act of [
      () => svc.requestClose('t1', 'u1', 'c1', null),
      () => svc.decideClose('t1', 'u1', 'c1', { decision: 'approved' }, null),
      () => svc.generatePass('t1', 'u1', 'c1', null),
      () => svc.returnToApproval('t1', 'u1', 'c1', { reason: 'x'.repeat(30) }, null),
    ]) await expect(act()).rejects.toMatchObject({ code: 'SETTLEMENT_CYCLES_OFF' });
    expect(uow.run).not.toHaveBeenCalled();
    expect((flags.isEnabled.mock.calls as unknown as unknown[][]).map((c) => [c[0], c[1]])).toEqual(Array(4).fill(['settlement_cycles', { tenantId: 't1' }]));
  });
});

describe('PC-56 FOLLOW-11 · (5) the lapse clock is in SCHEDULED_JOB_REGISTRY at the table\'s cadence', () => {
  const env = { ...process.env };
  let app: INestApplication | undefined;
  beforeAll(() => {
    process.env.NODE_ENV = process.env.NODE_ENV || 'test';
    process.env.JWT_ACCESS_SECRET = process.env.JWT_ACCESS_SECRET || fresh();
    process.env.AUTH_HASH_PEPPER = process.env.AUTH_HASH_PEPPER || fresh();
    process.env.SHARD_COUNT = process.env.SHARD_COUNT || '1';
    process.env.DATABASE_URL = process.env.DATABASE_URL || 'postgres://127.0.0.1:1/follow11_never_dialled';
  });
  afterAll(async () => { await app?.close().catch(() => undefined); process.env = env; });

  it('MembershipsModule registers membership-lapse (hourly)', async () => {
    const { AppModule } = await import('../app.module');
    const { MembershipsModule } = await import('../modules/memberships/memberships.module');
    app = await NestFactory.create(AppModule, { logger: false, abortOnError: false });
    const jobs = app.get<ScheduledJobRegistry>(SCHEDULED_JOB_REGISTRY, { strict: false });
    if (!new Set(jobs.list().map((j) => j.name)).has(MEMBERSHIP_LAPSE_JOB)) app.get(MembershipsModule, { strict: false }).onModuleInit();
    const byName = new Map(jobs.list().map((j) => [j.name, j.intervalMs]));
    expect([MEMBERSHIP_LAPSE_JOB, byName.get(MEMBERSHIP_LAPSE_JOB)]).toEqual(['membership-lapse', CLOCK_CADENCE_MS['membership-lapse']]);
    expect(CLOCK_CADENCE_MS['membership-lapse']).toBe(60 * 60_000);
  }, 120_000);
});
