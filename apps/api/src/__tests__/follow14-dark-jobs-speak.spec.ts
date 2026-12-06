// src/__tests__/follow14-dark-jobs-speak.spec.ts · PC-56 FOLLOW-14 — THE DARK JOBS SPEAK CORRECTLY BEFORE THEY GO ON (unit, no database).
//
// Runs under BOTH `TZ=Asia/Kolkata` (jest.config.js, project unit) and `TZ=UTC` (jest.utc.config.js): nothing here may depend on the
// process's zone. The live proofs (kv_relay / kv_app logins, the real chain, the session TimeZone forced to UTC and to Asia/Kolkata) are
// follow14-dark-jobs-speak.integration.spec.ts and the worker's follow14-plan-change-notice.kv-relay.spec.ts.
//   F13-1 the settlement day is the India calendar day: 18:29Z is that IST day, 18:30Z the next; the claim, the statement and the dry
//         run state midnight IST in SQL, the SAME predicate (pinned here, character for character); the cycles count the same way;
//   F13-3 tenancy.plan_change_applied: a map row, a recipient key the worker's payload really carries, copy that names both plans and the
//         date and never a price; 0271 grants kv_relay exactly plans (id, default_name);
//   F13-4 the canceller is never notified of their own cancel; the timeout (and an administrator who is neither party) notifies both;
//   F13-5 reminders are milestones (7 / 1 / 0, named), deduped on (batch, milestone): an already-sent milestone writes nothing.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { addDays, istCalendarDay, previousIstDayWindow, SETTLEMENT_TIME_ZONE } from '../core/jobs/date-window';
import { SettlementLineRepository } from '../modules/payments/repositories/settlement-line.repository';
import { SettlementStatementsCadenceJob } from '../modules/payments/jobs/settlement-statements.cadence-job';
import { NOTIFICATION_EVENT_MAP } from '../modules/communication/events/notification-event-map';
import { DomainEventFanoutHandler } from '../modules/communication/events/handlers/domain-event-fanout.handler';
import { EquipmentBooking, SYSTEM_CANCELLER } from '../modules/equipment/domain/equipment-booking.entity';
import { BATCH_EXPIRY_MILESTONE_DAYS, milestoneExpiryDates, milestoneOn } from '../modules/catalogue/domain/batch-expiry-milestones';
import { BatchExpiryAlertsJob } from '../modules/catalogue/jobs/batch-expiry-alerts.job';
import { ProductBatch } from '../modules/catalogue/domain/product-batch.entity';
import { ProductBatchService } from '../modules/catalogue/services/product-batch.service';
import { ProductBatchRepository } from '../modules/catalogue/repositories/product-batch.repository';

const REPO = resolve(__dirname, '../../../..');
const read = (rel: string) => readFileSync(resolve(REPO, rel), 'utf8');
const M0271 = read('db/migrations/0271_follow14_dark_jobs_speak.sql');
const SQL0271 = M0271.split('\n').filter((l) => !l.trimStart().startsWith('--')).join('\n');
const SEED_NOTICES = read('db/seeds/core/0007_notification_events_templates.sql');
const BACKFILL = SEED_NOTICES.indexOf('-- NOTE (TENANT-6d-1): the block above sits BEFORE this backfill on purpose.');
const flat = (sql: string) => sql.replace(/\s+/g, ' ').trim();
/** The SQL a repository method sends, recorded (no database). */
async function sqlOf(fn: (tx: { query: (sql: string, p: unknown[]) => Promise<{ rows: unknown[]; rowCount: number }> }) => Promise<unknown>): Promise<string[]> {
  const sent: string[] = [];
  await fn({ query: async (sql: string) => { sent.push(flat(sql)); return { rows: [{ gross: '0', commission: '0', tax: '0', net: '0', n: 0 }], rowCount: 0 }; } });
  return sent;
}
const IST_EDGE = (n: number) => `($${n}::date::timestamp AT TIME ZONE 'Asia/Kolkata')`;

describe('PC-56 FOLLOW-14 · F13-1 · the settlement day is the India calendar day', () => {
  it('18:29Z is still that IST day; 18:30Z is the next — whatever the process TZ is', () => {
    expect(SETTLEMENT_TIME_ZONE).toBe('Asia/Kolkata');
    expect(istCalendarDay(new Date('2026-07-10T18:29:59.999Z'))).toBe('2026-07-10');
    expect(istCalendarDay(new Date('2026-07-10T18:30:00.000Z'))).toBe('2026-07-11');
    expect(istCalendarDay(new Date('2026-12-31T18:30:00Z'))).toBe('2027-01-01');
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
    expect(addDays('2028-02-28', 1)).toBe('2028-02-29');
  });

  it('the nightly window is yesterday\'s IST day: 02:00Z → the previous day; 19:00Z (00:30 IST) → the UTC day just ending', () => {
    expect(previousIstDayWindow(new Date('2026-07-10T02:00:00Z'))).toEqual({ from: '2026-07-09', to: '2026-07-10' });
    expect(previousIstDayWindow(new Date('2026-07-10T18:29:00Z'))).toEqual({ from: '2026-07-09', to: '2026-07-10' });
    expect(previousIstDayWindow(new Date('2026-07-10T18:30:00Z'))).toEqual({ from: '2026-07-10', to: '2026-07-11' });
    expect(previousIstDayWindow(new Date('2026-01-01T00:00:00Z'))).toEqual({ from: '2025-12-31', to: '2026-01-01' });
  });

  it('the cadence job claims yesterday\'s IST day and generates with basis ist_day', async () => {
    const lines = { findSellersWithOpenLines: jest.fn(async () => [{ tenantId: 't', sellerUserId: 's' }]) };
    const statements = { generate: jest.fn(async () => ({ id: 'x', statementNo: 'n', periodStart: '2026-07-10', periodEnd: '2026-07-11', grossMinor: '0', commissionMinor: '0', taxMinor: '0', netMinor: '0' })) };
    const flags = { isEnabled: jest.fn(async (k: string) => k === 'settlement_statements_nightly') };
    const pool = { connect: async () => ({ query: async () => ({ rows: [] }), release: () => undefined }) };
    const r = await new SettlementStatementsCadenceJob(1, lines as never, statements as never, flags as never).tick(pool as never, new Date('2026-07-10T19:00:00Z'));
    expect([r.from, r.to]).toEqual(['2026-07-10', '2026-07-11']);
    expect(statements.generate.mock.calls).toEqual([['t', 's', '2026-07-10', '2026-07-11', 'system', null, 'ist_day']]);
  });

  it('the claim states midnight IST in SQL — never the session TimeZone — and refuses anything but two calendar days', async () => {
    const repo = new SettlementLineRepository();
    const [claim] = await sqlOf((tx) => repo.findSellersWithOpenLines(tx as never, '2026-07-10', '2026-07-11', 5));
    expect(claim).toContain(`created_at >= ${IST_EDGE(1)} AND created_at < ${IST_EDGE(2)}`);
    expect(claim).not.toMatch(/\$\d::timestamptz/);
    await expect(repo.findSellersWithOpenLines({ query: jest.fn() } as never, '2026-07-10T00:00:00Z', '2026-07-11', 5)).rejects.toThrow(/YYYY-MM-DD/);
  });

  it('the statement (aggregate + link) with basis ist_day reads exactly the claim\'s window; the on-demand default (instant) is unchanged', async () => {
    const repo = new SettlementLineRepository();
    const ist = [...await sqlOf((tx) => repo.aggregateOpenForUpdate(tx as never, 't', 's', '2026-07-10', '2026-07-11', 'ist_day')),
      ...await sqlOf((tx) => repo.linkToStatement(tx as never, 't', 's', '2026-07-10', '2026-07-11', 'st', 'ist_day'))];
    for (const q of ist) expect(q).toContain(`created_at >= ${IST_EDGE(3)} AND created_at < ${IST_EDGE(4)}`);
    const instant = [...await sqlOf((tx) => repo.aggregateOpenForUpdate(tx as never, 't', 's', '2026-07-10', '2026-07-11')),
      ...await sqlOf((tx) => repo.linkToStatement(tx as never, 't', 's', '2026-07-10', '2026-07-11', 'st'))];
    for (const q of instant) expect(q).toContain('created_at >= $3::timestamptz AND created_at < $4::timestamptz');
  });

  it('the dry run\'s night and backlog use the claim\'s predicate, character for character (shared rule, pinned)', async () => {
    const report = createRequire(__filename)(resolve(REPO, 'db/scripts/report-settlement-statements-nightly.js')) as { NIGHT_SQL: string; BACKLOG_SQL: string; windowFor: (d: string) => { from: string; to: string } };
    const [claim] = await sqlOf((tx) => new SettlementLineRepository().findSellersWithOpenLines(tx as never, '2026-07-10', '2026-07-11', 5));
    const where = /WHERE (statement_id IS NULL AND created_at >= .+? AND created_at < .+?\)) ORDER BY/.exec(claim)?.[1];
    expect(where).toBeDefined();
    const prefixed = (where as string).replace(/\b(statement_id|created_at)\b/g, 'l.$1');
    expect(flat(report.NIGHT_SQL)).toContain(`WHERE ${prefixed} GROUP BY`);
    expect(flat(report.BACKLOG_SQL)).toContain(`WHERE l.statement_id IS NULL AND l.created_at < ${IST_EDGE(1)}`);
    expect(report.windowFor('2026-07-11')).toEqual(previousIstDayWindow(new Date('2026-07-11T02:00:00Z')));
  });

  it('the settlement cycles count their days the same way (FOLLOW-11, same session-TZ shape → same rule) and generate with ist_day', () => {
    const cyc = flat(read('apps/api/src/modules/payments/repositories/settlement-cycle.repository.ts'));
    const sellers = /async sellersInPeriod[\s\S]*?LIMIT \$\{/.exec(cyc)?.[0] ?? '';
    const count = /async countSellersInPeriod[\s\S]*?\[tenantId, period\.startIso, period\.endIso\]/.exec(cyc)?.[0] ?? '';
    expect(sellers).toContain(`l.created_at >= ${IST_EDGE(2)} AND l.created_at < (($3::date + 1)::timestamp AT TIME ZONE 'Asia/Kolkata')`);
    expect(count).toContain(`created_at >= ${IST_EDGE(2)} AND created_at < (($3::date + 1)::timestamp AT TIME ZONE 'Asia/Kolkata')`);
    for (const q of [sellers, count]) expect(q).not.toMatch(/\$\d::timestamptz/);
    const svc = read('apps/api/src/modules/payments/services/settlement-cycle.service.ts');
    expect(svc).toContain('const from = c.periodStart;');
    expect(svc).toContain('const to = addDays(c.periodEnd, 1);');
    expect(svc).toContain("this.statements.generate(tenantId, s.sellerUserId, from, to, actorUserId, ip, 'ist_day')");
  });
});

describe('PC-56 FOLLOW-14 · F13-2 · the backlog stays a founder decision', () => {
  it('LAUNCH-FLAGS.md says it; the dry run labels the section and the job never reads older lines', () => {
    expect(read('docs/production-backlog/LAUNCH-FLAGS.md')).toContain('review the dry run\'s backlog before ON; a one-off backfill is a separate founder decision');
    const script = read('db/scripts/report-settlement-statements-nightly.js');
    expect(script).toContain('BACKLOG: older open lines the nightly job will NEVER statement');
  });
});

describe('PC-56 FOLLOW-14 · F13-3 · tenancy.plan_change_applied reaches the tenant\'s owners', () => {
  const worker = read('apps/worker/src/jobs/pending-plan-change.job.ts');
  it('a map row to tenant.plan_change_applied whose recipient key the worker\'s payload really carries', () => {
    const row = NOTIFICATION_EVENT_MAP.find((r) => r.outboxType === 'tenancy.plan_change_applied');
    expect(row).toEqual({ outboxType: 'tenancy.plan_change_applied', eventCode: 'tenant.plan_change_applied', recipientKeys: ['recipientUserIds'] });
    for (const key of ['recipientUserIds: owners.rows.map', 'fromPlanName: nameOf(d.plan_id)', 'toPlanName: nameOf(d.pending_plan_id)', 'effectiveOn: d.eff.split']) expect([key, worker.includes(key)]).toEqual([key, true]);
    // the owners: active, unsuspended tenant_admin holders (setting-governance's definition)
    expect(flat(worker)).toContain("WHERE utr.tenant_id = $1 AND ro.code = 'tenant_admin' AND utr.is_active AND utr.deleted_at IS NULL AND NOT EXISTS (SELECT 1 FROM tenant_member_suspensions s");
  });

  it('the copy (push + in-app × en / hi / gu) names both plans and the date — and never a price', () => {
    const rows = [...SEED_NOTICES.slice(0, BACKFILL).matchAll(/^ \('tenant\.plan_change_applied','(push|inapp)','([a-z]{2})',NULL,'(.*)',NULL,true\),?$/gm)];
    expect(rows.map((m) => `${m[1]}/${m[2]}`).sort()).toEqual(['inapp/en', 'inapp/gu', 'inapp/hi', 'push/en', 'push/gu', 'push/hi']);
    for (const m of rows) {
      const vars = new Set([...m[3].matchAll(/\{\{\s*([a-zA-Z]+)\s*\}\}/g)].map((x) => x[1]));
      expect([m[1], m[2], [...vars].sort()]).toEqual([m[1], m[2], ['effectiveOn', 'fromPlanName', 'toPlanName']]);
      expect(m[3]).not.toMatch(/price|Minor|amount|₹|Rs\.?|INR|\{\{\s*currency/i);
    }
    expect(SEED_NOTICES.slice(0, BACKFILL)).toMatch(/\('tenant\.plan_change_applied', '[^']+', 'important', '\["push","inapp"\]', true, false\)/);
  });

  it('0271 catalogues it and grants kv_relay exactly plans (id, default_name) — no price column, no table-wide privilege', () => {
    expect(SQL0271).toMatch(/\('tenant\.plan_change_applied', '[^\n]*', 'important', '\["push","inapp"\]', true, false\)/);
    expect([...SQL0271.matchAll(/\bGRANT\b[^;]*;/g)].map((m) => flat(m[0]))).toEqual([
      'GRANT SELECT (id, default_name) ON plans TO kv_relay;', 'GRANT SELECT, INSERT ON batch_expiry_reminders TO kv_app;']);
    expect(SQL0271).toContain("IF got IS DISTINCT FROM ARRAY['SELECT(default_name)', 'SELECT(id)'] THEN");
  });
});

describe('PC-56 FOLLOW-14 · F13-4 · a person is never notified of their own action', () => {
  const booking = () => EquipmentBooking.rehydrate({ id: 'bk1', tenantId: 't', bookingNo: 'EQ-1', renterUserId: 'renter', assetId: 'a', ownerUserId: 'owner',
    operatorUserId: null, taskDesc: null, rateBasis: 'hour' as never, rateMinor: 1n, estQuantityCenti: 100n, actualQuantityCenti: null,
    scheduledAt: new Date(), status: 'quoted', advanceMinor: 0n, totalMinor: null, startOtpHash: null, startedAt: null, completedAt: null });
  const row = NOTIFICATION_EVENT_MAP.find((r) => r.outboxType === 'equipment.booking_cancelled')!;
  /** Who the fan-out would notify for this cancel's real payload. */
  async function notified(by: string | null): Promise<string[] | null> {
    const b = booking();
    b.cancel(by === null ? 'confirm_timeout' : 'changed my mind', by === null ? SYSTEM_CANCELLER : b.cancellerFor(by));
    const ev = b.pullEvents()[0];
    const fanout = jest.fn(async () => undefined);
    await new DomainEventFanoutHandler(row, { fanout } as never).handle({ id: '1', tenantId: 't', aggregateType: 'equipment_booking', aggregateId: 'bk1', eventType: ev.type, payload: ev.payload }, {} as never);
    return fanout.mock.calls.length ? (fanout.mock.calls[0] as unknown as [unknown, { recipients: string[] }])[1].recipients : null;
  }

  it('the cancel names who cancelled (role + user), additively', () => {
    const b = booking(); b.cancel('x', b.cancellerFor('owner'));
    expect(b.pullEvents()[0].payload).toEqual({ bookingId: 'bk1', from: 'quoted', to: 'cancelled', reason: 'x', bookingNo: 'EQ-1', renterUserId: 'renter', ownerUserId: 'owner',
      cancelledByRole: 'owner', cancelledByUserId: 'owner' });
    expect([booking().cancellerFor('renter'), booking().cancellerFor('desk')]).toEqual([{ role: 'renter', userId: 'renter' }, { role: 'admin', userId: 'desk' }]);
    expect(row.excludeKey).toBe('cancelledByUserId');
  });

  it('the renter cancels → only the owner; the owner cancels → only the renter; an administrator or the timeout → both', async () => {
    expect(await notified('renter')).toEqual(['owner']);
    expect(await notified('owner')).toEqual(['renter']);
    expect(await notified('desk')).toEqual(['renter', 'owner']);
    expect(await notified(null)).toEqual(['renter', 'owner']);
  });

  it('the service passes the actor on a person\'s cancel and the system on the timeout', () => {
    const svc = read('apps/api/src/modules/equipment/services/equipment-booking.service.ts');
    expect(svc).toContain('booking.cancel(reason, booking.cancellerFor(actor.userId));');
    expect(svc).toContain("booking.cancel('confirm_timeout', SYSTEM_CANCELLER);");
  });
});

describe('PC-56 FOLLOW-14 · F13-5 · expiry reminders are milestones, deduped on (batch, milestone)', () => {
  it('the milestones are named constants: 7 days before, 1 day before, the day itself', () => {
    expect([...BATCH_EXPIRY_MILESTONE_DAYS]).toEqual([7, 1, 0]);
    expect(milestoneExpiryDates('2026-12-06')).toEqual(['2026-12-13', '2026-12-07', '2026-12-06']);
    expect(['2026-12-13', '2026-12-07', '2026-12-06', '2026-12-10', '2026-12-05'].map((d) => milestoneOn(d, '2026-12-06'))).toEqual([7, 1, 0, null, null]);
    expect(read('apps/api/src/modules/catalogue/domain/batch-expiry-milestones.ts')).toContain('TODO(tenant setting)');
  });

  it('the job claims the milestone days of TODAY IN INDIA and counts only reminders actually written (an already-sent milestone is not)', async () => {
    const pool = { connect: async () => ({ query: async () => ({ rows: [] }), release: () => undefined }) };
    const due = [{ id: 'b7', tenantId: 't', productId: 'p', expiryDate: '2026-12-14' }, { id: 'b0', tenantId: 't', productId: 'p', expiryDate: '2026-12-07' }];
    const repo = { findExpiringSoon: jest.fn(async () => due) };
    const batches = { flagExpiring: jest.fn(async (...a: unknown[]) => a[1] === 'b7') };   // b0's day-0 reminder was already sent
    const r = await new BatchExpiryAlertsJob(pool as never, repo as never, batches as never, { isEnabled: async () => true } as never)
      .run(undefined, new Date('2026-12-06T19:00:00Z'));   // 00:30 IST on 07/12
    expect((repo.findExpiringSoon.mock.calls[0] as unknown[])[1]).toEqual(['2026-12-14', '2026-12-08', '2026-12-07']);
    expect(batches.flagExpiring.mock.calls).toEqual([['t', 'b7', 'p', '2026-12-14', 7], ['t', 'b0', 'p', '2026-12-07', 0]]);
    expect(r).toEqual({ switchedOff: false, alerted: 1, failed: 0 });
  });

  it('flagExpiring records (batch, milestone) first; already recorded → nothing is written', async () => {
    const writes: unknown[] = [];
    const batch = ProductBatch.rehydrate({ id: 'pb1', tenantId: 't', productId: 'p1', sellerUserId: 'owner1', batchNo: 'BT-7', mfgDate: null, expiryDate: '2026-12-20',
      mrpMinor: null, currencyCode: 'INR', qtyReceived: 5, qtyRemaining: 5, unitCode: 'kg', isRecalled: false, recallReason: null });
    const sent = new Set<string>();
    const repo = { getInTx: jest.fn(async () => batch),
      recordReminder: jest.fn(async (_tx: unknown, t: string, b: string, d: number) => { const k = `${t}|${b}|${d}`; if (sent.has(k)) return false; sent.add(k); return true; }) };
    const svc = new ProductBatchService({ run: async (_t: string, fn: (tx: unknown) => unknown) => fn({}) } as never,
      { write: async (_tx: unknown, e: unknown) => { writes.push(e); } } as never, null as never, null as never, null as never, repo as never, null as never);
    expect(await svc.flagExpiring('t', 'pb1', 'p1', '2026-12-20', 7)).toBe(true);
    expect(await svc.flagExpiring('t', 'pb1', 'p1', '2026-12-20', 7)).toBe(false);   // a re-run: nothing
    expect(await svc.flagExpiring('t', 'pb1', 'p1', '2026-12-20', 1)).toBe(true);    // the next milestone is its own
    expect(writes).toHaveLength(2);
    expect(repo.recordReminder.mock.calls.map((c) => c.slice(1))).toEqual([['t', 'pb1', 7, '2026-12-20'], ['t', 'pb1', 7, '2026-12-20'], ['t', 'pb1', 1, '2026-12-20']]);
  });

  it('the durable key is (tenant, batch, milestone): the INSERT\'s conflict target and 0271\'s primary key both carry days_before', async () => {
    const [ins] = await sqlOf((tx) => new ProductBatchRepository(null as never).recordReminder(tx as never, 't', 'b', 7, '2026-12-20'));
    expect(ins).toContain('ON CONFLICT (tenant_id, batch_id, days_before) DO NOTHING');
    expect(flat(SQL0271)).toContain('PRIMARY KEY (tenant_id, batch_id, days_before)');
    expect(flat(SQL0271)).toContain('CHECK (days_before IN (7, 1, 0))');
  });
});
