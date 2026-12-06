// src/__tests__/follow13-loose-ends.spec.ts · PC-56 FOLLOW-13 — LOOSE ENDS TIED, DARK (unit, no database).
//
// The live proofs (kv_relay / kv_admin roles, the real chain, the real dry-run script) are follow13-loose-ends.integration.spec.ts. Here:
//   (1) the new flag `settlement_statements_nightly` is SEEDED OFF, platform-shaped, in migration 0270 AND seed core/0009;
//   (2) T-1 · the nightly statement clock reads its flag FIRST (OFF → no connection, no claim, no statement, no audit), passes the audit
//       actor 'system' (which AuditWriter records as NULL / role `system` — the old 'system-scheduled-job' was passed through into a uuid
//       column, which is why no statement was ever issued), and still skips a cycle-owned tenant when ON;
//   (3) T-2 · 0270's batch machine is payout-batch.state.ts plus approved → executed ONLY (0268's admin open → approved | returned gone),
//       the REVOKE names exactly the six writerless kv_admin columns, and the self-check asserts the exact remaining set;
//   (4) T-3 · every event code the three FOLLOW-10b / FOLLOW-11 clocks emit has a map row with a recipient key the payload really
//       carries, a catalogue row, and push + in-app copy in en / hi / gu above seed core/0007's version backfill.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { AuditWriter } from '../core/audit/audit.writer';
import {
  SettlementStatementsCadenceJob, SETTLEMENT_STATEMENTS_NIGHTLY_FLAG, SYSTEM_ACTOR,
} from '../modules/payments/jobs/settlement-statements.cadence-job';
import { PAYOUT_BATCH_STATUSES, PAYOUT_BATCH_TRANSITIONS } from '../modules/payments/domain/payout-batch.state';
import { NOTIFICATION_EVENT_MAP } from '../modules/communication/events/notification-event-map';
import { EquipmentBooking } from '../modules/equipment/domain/equipment-booking.entity';
import { ProductBatch } from '../modules/catalogue/domain/product-batch.entity';
import { ProductBatchService } from '../modules/catalogue/services/product-batch.service';

const REPO = resolve(__dirname, '../../../..');
const read = (rel: string) => readFileSync(resolve(REPO, rel), 'utf8');
const M0270 = read('db/migrations/0270_follow13_loose_ends_dark.sql');
const SQL0270 = M0270.split('\n').filter((l) => !l.trimStart().startsWith('--')).join('\n');
const SEED_FLAGS = read('db/seeds/core/0009_feature_flags.sql');
const SEED_NOTICES = read('db/seeds/core/0007_notification_events_templates.sql');

/** The VALUES rows for `key` (a line that STARTS with `('key',`), each reduced to `is_enabled, rollout_pct, rules`. */
function rowsOf(sql: string, key: string): string[][] {
  return sql.split('\n').filter((l) => l.trimStart().startsWith(`('${key}',`)).map((line) => {
    const m = /,\s*(true|false)\s*,\s*(\d+)\s*,\s*'([^']*)'\s*\)\s*,?\s*$/.exec(line);
    return m ? [m[1], m[2], m[3]] : ['UNPARSED'];
  });
}

describe('PC-56 FOLLOW-13 · (1) `settlement_statements_nightly` is seeded OFF', () => {
  it('OFF (is_enabled false, rollout 100, no rules) in 0270 and in seed core/0009 — exactly one row each; 0270 asserts it', () => {
    expect(['migration', rowsOf(M0270, 'settlement_statements_nightly')]).toEqual(['migration', [['false', '100', '{}']]]);
    expect(['seed', rowsOf(SEED_FLAGS, 'settlement_statements_nightly')]).toEqual(['seed', [['false', '100', '{}']]]);
    expect(SQL0270).toContain(`IF flag IS DISTINCT FROM 'false/100/{}' THEN`);
    expect(SETTLEMENT_STATEMENTS_NIGHTLY_FLAG).toBe('settlement_statements_nightly');
  });
});

describe('PC-56 FOLLOW-13 · (2) T-1 · the nightly statement clock: dark and honest', () => {
  const ok = (s: string) => ({ id: `st-${s}`, statementNo: `N-${s}`, periodStart: '2026-07-09', periodEnd: '2026-07-10', grossMinor: '1000', commissionMinor: '100', taxMinor: '50', netMinor: '850' });
  const pool = () => ({ connect: jest.fn(async () => ({ query: jest.fn(async () => ({ rows: [] })), release: jest.fn() })) });
  const sellers = [{ tenantId: 'tOn', sellerUserId: 's1' }, { tenantId: 'tOff', sellerUserId: 's2' }];

  it('OFF: one tenantless flag read, then nothing — no connection, no claim, no statement (so no audit row is ever attempted)', async () => {
    const p = pool(); const lines = { findSellersWithOpenLines: jest.fn() }; const statements = { generate: jest.fn() };
    const flags = { isEnabled: jest.fn(async () => false) };
    const r = await new SettlementStatementsCadenceJob(1, lines as never, statements as never, flags as never).tick(p as never, new Date('2026-07-10T03:00:00Z'));
    expect(r.switchedOff).toBe(true);
    expect(flags.isEnabled.mock.calls).toEqual([['settlement_statements_nightly']]);
    expect([p.connect.mock.calls.length, lines.findSellersWithOpenLines.mock.calls.length, statements.generate.mock.calls.length]).toEqual([0, 0, 0]);
  });

  it('ON: yesterday\'s window, actor \'system\', and a tenant whose settlement_cycles is ON is still skipped (never both)', async () => {
    const p = pool(); const lines = { findSellersWithOpenLines: jest.fn(async () => sellers) };
    const statements = { generate: jest.fn(async (_t: string, s: string) => ok(s)) };
    const flags = { isEnabled: jest.fn(async (key: string, ctx?: { tenantId?: string }) =>
      key === 'settlement_statements_nightly' || (key === 'settlement_cycles' && ctx?.tenantId === 'tOn')) };
    const r = await new SettlementStatementsCadenceJob(1, lines as never, statements as never, flags as never).tick(p as never, new Date('2026-07-10T03:00:00Z'));
    expect(r).toEqual({ switchedOff: false, from: '2026-07-09', to: '2026-07-10', generated: 1, skipped: 1, failed: 0 });
    expect(statements.generate.mock.calls).toEqual([['tOff', 's2', '2026-07-09', '2026-07-10', 'system', null, 'ist_day']]);
    expect(SYSTEM_ACTOR).toBe('system');
  });

  it('the actor is the one AuditWriter records as a system act: \'system\' → actor NULL, role system; the old string reached the uuid column', async () => {
    const sent: unknown[][] = [];
    const writer = new AuditWriter(null as never);
    const tx = { query: async (_sql: string, params: unknown[]) => { sent.push(params); return { rows: [] }; } };
    await writer.write(tx as never, { tenantId: 't', actorUserId: SYSTEM_ACTOR, action: 'settlement.statement_generated' });
    expect([sent[0][1], sent[0][2]]).toEqual([null, 'system']);
    await writer.write(tx as never, { tenantId: 't', actorUserId: 'system-scheduled-job', action: 'settlement.statement_generated' });
    expect(sent[1][1]).toBe('system-scheduled-job');   // why every nightly statement rolled back before FOLLOW-13 (uuid column)
  });

  it('the cadence source passes SYSTEM_ACTOR to the run, and nowhere names the old actor string in code', () => {
    const src = read('apps/api/src/modules/payments/jobs/settlement-statements.cadence-job.ts');
    const code = src.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*\*)/.test(l)).join('\n');
    expect(code).toContain('await job.run(from, to, SYSTEM_ACTOR)');
    expect(code).not.toContain('system-scheduled-job');
  });
});

describe('PC-56 FOLLOW-13 · (3) T-2 · 0270: the batch machine and kv_admin\'s grant', () => {
  /** The `WHEN 'x' THEN NEW.status IN (...)` arms of 0270's batch CASE. */
  const arms = (() => {
    const from = SQL0270.indexOf('legal := CASE OLD.status\n');
    expect(from).toBeGreaterThan(-1);
    const body = SQL0270.slice(from, SQL0270.indexOf('ELSE false END', from));
    const out: Record<string, string[]> = {};
    for (const m of body.matchAll(/WHEN '([a-z_]+)'\s+THEN NEW\.status IN \(([^)]*)\)/g)) out[m[1]] = [...m[2].matchAll(/'([a-z_]+)'/g)].map((x) => x[1]).sort();
    return out;
  })();

  it('each arm = payout-batch.state.ts ∪ { approved → executed } — open → approved | returned are gone', () => {
    const want: Record<string, string[]> = {};
    for (const s of PAYOUT_BATCH_STATUSES) {
      const to = [...PAYOUT_BATCH_TRANSITIONS[s], ...(s === 'approved' ? ['executed'] : [])].sort();
      if (to.length) want[s] = to;
    }
    expect(arms).toEqual(want);
    expect(arms.open).toEqual(['executing', 'failed']);
  });

  it('the admin evidence columns are frozen after INSERT, by name; the rest of 0268\'s body is kept (its named refusals)', () => {
    expect(SQL0270).toContain('PAYOUT_BATCH_FROZEN_FIELD (0270)');
    expect(SQL0270).toContain('PAYOUT_BATCH_ILLEGAL_TRANSITION (0270)');
    for (const n of ['PAYOUT_BATCH_INSERT_NOT_DRAFT (0268)', 'PAYOUT_BATCH_TERMINAL (0268)', 'PAYOUT_BATCH_EXECUTE_AT_EARLIER (0268)']) expect([n, SQL0270.includes(n)]).toEqual([n, true]);
    expect(SQL0270).toContain("RAISE EXCEPTION '0270: assert_payout_batch_moves() is no longer 0268''s body");   // the body guard
    expect(SQL0270).toContain('LANGUAGE plpgsql SET search_path = public, pg_temp AS $$');
  });

  it('the REVOKE is exactly the six writerless columns; the self-check pins the remaining set; nothing is GRANTed', () => {
    expect(SQL0270).toContain('REVOKE UPDATE (status, approved_by_admin_id, approved_at, returned_by_admin_id, returned_at, return_reason) ON payout_batches FROM kv_admin;');
    expect(SQL0270).toContain("ARRAY['SELECT(*)', 'UPDATE(preflight)', 'UPDATE(preflight_at)', 'UPDATE(updated_at)']");
    expect(SQL0270).not.toMatch(/\bGRANT\b/);
  });

  it('the survey still holds: admin-api writes payout_batches in exactly one statement, the preflight record\'s three columns', () => {
    const repo = read('apps/admin-api/src/modules/payout-ops/repositories/payout-ops.repository.ts');
    const writes = [...repo.matchAll(/(UPDATE|INSERT INTO|DELETE FROM)\s+payout_batches\b[^`]*/g)].map((m) => m[0].replace(/\s+/g, ' ').trim());
    expect(writes).toEqual(['UPDATE payout_batches SET preflight = $2::jsonb, preflight_at = now(), updated_at = now() WHERE id = $1']);
  });
});

describe('PC-56 FOLLOW-13 · (4) T-3 · every code the three dark clocks emit reaches a person, in en / hi / gu', () => {
  // The three FOLLOW-10b / FOLLOW-11 clocks and what they write to the outbox → the catalogue code the map sends.
  const EMITTED: Array<{ job: string; outboxType: string }> = [
    { job: 'batch-expiry-alerts (FOLLOW-10b)', outboxType: 'catalogue.batch_expiring' },
    { job: 'equipment-booking-confirm-timeout (FOLLOW-10b)', outboxType: 'equipment.booking_cancelled' },
    { job: 'membership-lapse (FOLLOW-11)', outboxType: 'memberships.past_due' },
    { job: 'membership-lapse (FOLLOW-11)', outboxType: 'memberships.expired' },
    // PC-56 FOLLOW-14 F13-3: the plan_downgrade_apply worker clock's notice (FOLLOW-13 finding F13-3) is held to the same rule
    { job: 'pending-plan-change (FOLLOW-10b, worker)', outboxType: 'tenancy.plan_change_applied' },
    // PC-56 FOLLOW-22 N-1 (F21-4): the payout settle paths' owner notice (a failed loan / co-op payout) is held to the same rule
    { job: 'payout settlement (FOLLOW-21 executor / webhook / reconciliation)', outboxType: 'payments.payout_owner_replan' },
  ];
  const backfill = SEED_NOTICES.indexOf('-- NOTE (TENANT-6d-1): the block above sits BEFORE this backfill on purpose.');
  /** `code/channel/lang` for every active platform template row in seed core/0007 ABOVE its version backfill. */
  const templates = (() => {
    const out = new Set<string>();
    for (const m of SEED_NOTICES.slice(0, backfill).matchAll(/\(\s*'([a-z_]+\.[a-z_.]+)'\s*,\s*'(push|inapp|sms|email|whatsapp)'\s*,\s*'([a-z]{2})'\s*,\s*NULL\s*,[^\n]*,\s*(true|false)\s*\)/g)) {
      if (m[4] === 'true') out.add(`${m[1]}/${m[2]}/${m[3]}`);
    }
    return out;
  })();

  for (const e of EMITTED) {
    it(`${e.job}: ${e.outboxType} → a map row, a catalogue row, push + in-app × en / hi / gu above the backfill`, () => {
      const row = NOTIFICATION_EVENT_MAP.find((r) => r.outboxType === e.outboxType);
      expect(row).toBeDefined();
      const code = (row as { eventCode: string }).eventCode;
      expect(SEED_NOTICES.slice(0, backfill)).toMatch(new RegExp(`\\(\\s*'${code.replace('.', '\\.')}'\\s*,\\s*'[^']+'\\s*,\\s*'important'`));
      const missing = ['push', 'inapp'].flatMap((c) => ['en', 'hi', 'gu'].map((l) => `${code}/${c}/${l}`)).filter((k) => !templates.has(k));
      expect([e.outboxType, missing]).toEqual([e.outboxType, []]);
    });
  }

  it('0270 catalogues the two FOLLOW-10b codes (the 0269 precedent: migration rows + seed copy)', () => {
    expect(SQL0270).toMatch(/\('catalogue\.batch_expiring',\s*'[^']+',\s*'important',\s*'\["push","inapp"\]',\s*true,\s*false\)/);
    expect(SQL0270).toMatch(/\('equipment\.booking_cancelled',\s*'[^']+',\s*'important',\s*'\["push","inapp"\]',\s*true,\s*false\)/);
  });

  it('every recipient key and every copy variable is really in the payload the emitter writes', async () => {
    // equipment: the timeout's cancel
    const b = EquipmentBooking.rehydrate({ id: 'bk1', tenantId: 't', bookingNo: 'EQ-0713-02', renterUserId: 'renter', assetId: 'a', ownerUserId: 'owner',
      operatorUserId: null, taskDesc: null, rateBasis: 'hour' as never, rateMinor: 1n, estQuantityCenti: 100n, actualQuantityCenti: null,
      scheduledAt: new Date(), status: 'quoted', advanceMinor: 0n, totalMinor: null, startOtpHash: null, startedAt: null, completedAt: null });
    b.cancel('confirm_timeout');
    const ev = b.pullEvents()[0];
    expect(ev.type).toBe('equipment.booking_cancelled');
    // FOLLOW-14 F13-4 adds who cancelled (the timeout: the system, nobody's own act)
    expect(ev.payload).toEqual({ bookingId: 'bk1', from: 'quoted', to: 'cancelled', reason: 'confirm_timeout', bookingNo: 'EQ-0713-02', renterUserId: 'renter', ownerUserId: 'owner',
      cancelledByRole: 'system', cancelledByUserId: null });

    // catalogue: the reminder names the store owner and carries batchNo + expiresOn (DD/MM/YYYY)
    const writes: Array<{ eventType: string; payload: Record<string, unknown> }> = [];
    const batch = ProductBatch.rehydrate({ id: 'pb1', tenantId: 't', productId: 'p1', sellerUserId: 'owner1', batchNo: 'BT-7', mfgDate: null, expiryDate: '2026-12-20',
      mrpMinor: null, currencyCode: 'INR', qtyReceived: 5, qtyRemaining: 5, unitCode: 'kg', isRecalled: false, recallReason: null });
    const repo = { getInTx: jest.fn(async () => batch), recordReminder: jest.fn(async () => true) };
    const svc = new ProductBatchService({ run: async (_t: string, fn: (tx: unknown) => unknown) => fn({}) } as never,
      { write: async (_tx: unknown, e: { eventType: string; payload: Record<string, unknown> }) => { writes.push(e); } } as never,
      null as never, null as never, null as never, repo as never, null as never);
    await svc.flagExpiring('t', 'pb1', 'p1', '2026-12-20', 7);
    expect(writes).toEqual([{ tenantId: 't', aggregateType: 'product_batch', aggregateId: 'pb1', eventType: 'catalogue.batch_expiring',
      payload: { v: 1, batchId: 'pb1', productId: 'p1', expiryDate: '2026-12-20', sellerUserId: 'owner1', batchNo: 'BT-7', expiresOn: '20/12/2026', daysBefore: 7 } }]);
    // a batch deleted since the claim writes nothing
    repo.getInTx.mockResolvedValueOnce(null as never);
    await svc.flagExpiring('t', 'pb1', 'p1', '2026-12-20', 7);
    expect(writes).toHaveLength(1);

    // the map's recipient keys are exactly those payload keys
    expect(NOTIFICATION_EVENT_MAP.find((r) => r.outboxType === 'catalogue.batch_expiring')?.recipientKeys).toEqual(['sellerUserId']);
    expect(NOTIFICATION_EVENT_MAP.find((r) => r.outboxType === 'equipment.booking_cancelled')?.recipientKeys).toEqual(['renterUserId', 'ownerUserId']);
    // the copy's variables are exactly the payload's
    const vars = (code: string) => new Set([...SEED_NOTICES.slice(0, backfill).matchAll(new RegExp(`\\('${code.replace('.', '\\.')}','(?:push|inapp)'[^\\n]*`, 'g'))]
      .flatMap((m) => [...m[0].matchAll(/\{\{\s*([a-zA-Z]+)\s*\}\}/g)].map((x) => x[1])));
    expect([...vars('catalogue.batch_expiring')].sort()).toEqual(['batchNo', 'expiresOn']);
    expect([...vars('equipment.booking_cancelled')]).toEqual(['bookingNo']);
  });
});
