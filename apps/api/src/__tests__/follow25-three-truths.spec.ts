// src/__tests__/follow25-three-truths.spec.ts · PC-56 FOLLOW-25 — NO SELF-NOTICE, NO EMPTY NOTICE, NO WAITING CLOSE (unit, no database).
//
// The live proofs are follow25-three-truths.integration.spec.ts (C-2, C-3: a kv_relay login, kv_app under RLS, the real close) and
// follow14-dark-jobs-speak.integration.spec.ts (C-1: the real EquipmentBookingService cancel and timeout over the real fan-out handler).
// Here:
//   C-1 (F13-4, STOPPED — already covered by FOLLOW-14): every path that cancels an equipment booking names its actor; the fan-out drops that
//       actor; a self-cancel from EVERY cancellable state (requested / quoted / confirmed) reaches only the counterparty; the timeout tells both;
//   C-2 (F17b-3): the items-released notice is never written for 0; the expiry notice IS written for 0, with the count, and its copy (seed
//       core/0007 = migration 0280) reads truthfully for 0, 1 and many in en / hi / gu;
//   C-3 (F18-3): the stall-release clock hands exactly the batches it released from to THE EXISTING close (PayoutBatchService.closeFinished),
//       after the releases; the close itself is unchanged — a batch with an unsettled item is left; a close failure never fails the tick.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { EquipmentBooking, SYSTEM_CANCELLER } from '../modules/equipment/domain/equipment-booking.entity';
import { DomainEventFanoutHandler } from '../modules/communication/events/handlers/domain-event-fanout.handler';
import { NOTIFICATION_EVENT_MAP } from '../modules/communication/events/notification-event-map';
import { NotificationTemplate } from '../modules/communication/domain/notification-template.entity';
import { PayoutBatchStallReleaseJob } from '../modules/payments/jobs/payout-batch-stall-release.job';
import { PayoutBatchStallReleaseService } from '../modules/payments/services/payout-batch-stall-release.service';
import { PayoutBatchExpiryService, PAYOUT_BATCH_EXPIRED_EVENT } from '../modules/payments/services/payout-batch-expiry.service';
import { PayoutBatchService } from '../modules/payments/services/payout-batch.service';
import { PayoutBatch } from '../modules/payments/domain/payout-batch.entity';

const REPO = resolve(__dirname, '../../../..');
const read = (rel: string) => readFileSync(resolve(REPO, rel), 'utf8');
const SEED_NOTICES = read('db/seeds/core/0007_notification_events_templates.sql');
const M0280 = read('db/migrations/0280_follow25_no_empty_notice.sql');
const BOOKING_SVC = read('apps/api/src/modules/equipment/services/equipment-booking.service.ts');
const H = 3_600_000;

// ---------------------------------------------------------------------------------------------------------------------------------------
// C-1
// ---------------------------------------------------------------------------------------------------------------------------------------
describe('PC-56 FOLLOW-25 · C-1 (F13-4) · nobody is notified of their own cancel — every path', () => {
  const RENTER = 'u-renter'; const OWNER = 'u-owner'; const DESK = 'u-desk';
  const row = NOTIFICATION_EVENT_MAP.find((r) => r.outboxType === 'equipment.booking_cancelled')!;
  const booking = (status: 'requested' | 'quoted' | 'confirmed') => EquipmentBooking.rehydrate({
    id: 'bk1', tenantId: 't1', bookingNo: 'EQ-1', renterUserId: RENTER, assetId: 'a1', ownerUserId: OWNER, operatorUserId: null, taskDesc: null,
    rateBasis: 'per_hour', rateMinor: 50000n, estQuantityCenti: 400n, actualQuantityCenti: null, scheduledAt: new Date('2026-12-07T04:00:00Z'),
    status, advanceMinor: status === 'confirmed' ? 1000n : 0n, totalMinor: null, startOtpHash: status === 'confirmed' ? 'h' : null,
    startedAt: null, completedAt: null });
  async function recipientsOf(payload: Record<string, unknown>): Promise<string[] | null> {
    const fanout = jest.fn(async () => undefined);
    await new DomainEventFanoutHandler(row, { fanout } as never).handle({ id: 'e1', tenantId: 't1', aggregateType: 'equipment_booking',
      aggregateId: 'bk1', eventType: 'equipment.booking_cancelled', payload } as never, {} as never);
    return fanout.mock.calls.length ? (fanout.mock.calls[0] as unknown as [unknown, { recipients: string[] }])[1].recipients : null;
  }

  it('the map row excludes the canceller named in the payload', () => {
    expect(row).toEqual({ outboxType: 'equipment.booking_cancelled', eventCode: 'equipment.booking_cancelled', recipientKeys: ['renterUserId', 'ownerUserId'], excludeKey: 'cancelledByUserId' });
  });

  it('the service has exactly two cancel paths, and each names its actor: the person\'s own cancel (cancellerFor) and the timeout (the system)', () => {
    const calls = [...BOOKING_SVC.matchAll(/booking\.cancel\(([^;]*)\);/g)].map((m) => m[1]);
    expect(calls).toEqual(['reason, booking.cancellerFor(actor.userId)', "'confirm_timeout', SYSTEM_CANCELLER"]);
  });

  for (const status of ['requested', 'quoted', 'confirmed'] as const) {
    it(`${status}: the renter cancels → only the owner; the owner cancels → only the renter; the desk → both`, async () => {
      const cases: Array<[string, string[]]> = [[RENTER, [OWNER]], [OWNER, [RENTER]], [DESK, [RENTER, OWNER]]];
      for (const [actor, expected] of cases) {
        const b = booking(status);
        b.cancel(undefined, b.cancellerFor(actor));
        const ev = b.pullEvents();
        expect(ev).toHaveLength(1);
        expect([status, actor, await recipientsOf(ev[0].payload)]).toEqual([status, actor, expected]);
      }
    });
  }

  it('an administrator who is herself the renter is the renter: her own cancel reaches only the owner', async () => {
    const b = booking('quoted');
    b.cancel('changed plans', b.cancellerFor(RENTER));
    const ev = b.pullEvents()[0];
    expect([ev.payload.cancelledByRole, await recipientsOf(ev.payload)]).toEqual(['renter', [OWNER]]);
  });

  it('the confirm-timeout (the system) tells both', async () => {
    const b = booking('requested');
    b.cancel('confirm_timeout', SYSTEM_CANCELLER);
    const ev = b.pullEvents()[0];
    expect([ev.payload.cancelledByRole, ev.payload.cancelledByUserId, await recipientsOf(ev.payload)]).toEqual(['system', null, [RENTER, OWNER]]);
  });
});

// ---------------------------------------------------------------------------------------------------------------------------------------
// C-2
// ---------------------------------------------------------------------------------------------------------------------------------------
describe('PC-56 FOLLOW-25 · C-2 (F17b-3) · no notice when nothing happened; the expiry notice says 0 truthfully', () => {
  const exec = new Date('2026-12-01T19:00:00Z');
  const stalled = { id: 'b1', tenantId: 't1', batchType: 'settlement', status: 'approved', executeAt: exec, preparedBy: 'maker1', dbNow: new Date(exec.getTime() + 80 * H) };
  const item = (id: string, o: Record<string, unknown> = {}) => ({ id, status: 'queued', autoAttempts: 0, gatewayPayoutId: null, failureCode: null, failureReason: null, nextRetryAt: null, ...o });
  const uow = { run: async (_t: string, fn: (tx: unknown) => unknown) => fn({}) };

  it('items-released: nothing never-sent to release → no outbox write; the guarded UPDATE releases 0 → no outbox write', async () => {
    for (const [items, released] of [[[item('p1', { autoAttempts: 1 })], ['p1']], [[item('p1')], []]] as const) {
      const outbox = { write: jest.fn() }; const audit = { write: jest.fn() };
      const repo = { lockForStallRelease: jest.fn(async () => stalled), queuedItemsForUpdate: jest.fn(async () => items),
        releaseStalled: jest.fn(async () => [...released]) };
      const svc = new PayoutBatchStallReleaseService(uow as never, repo as never, audit as never, outbox as never);
      expect(await svc.release('t1', 'b1')).toBeNull();
      expect(outbox.write).not.toHaveBeenCalled();
      expect(audit.write).not.toHaveBeenCalled();
    }
  });

  it('expiry: a batch that expires holding 0 payouts still writes ONE notice, with payoutCount 0', async () => {
    const outbox = { write: jest.fn() }; const audit = { write: jest.fn() };
    const repo = {
      lockForExpiry: jest.fn(async () => ({ id: 'b1', status: 'pending_approval', cutOffAt: new Date(exec.getTime() - H), executeAt: exec, dbNow: exec, preparedBy: 'maker1', batchType: 'settlement' })),
      expirePending: jest.fn(async () => true), releaseClaims: jest.fn(async () => 0),
    };
    const svc = new PayoutBatchExpiryService(uow as never, repo as never, audit as never, outbox as never);
    expect(await svc.expire('t1', 'b1')).toEqual({ batchId: 'b1', releasedClaims: 0 });
    expect(outbox.write).toHaveBeenCalledTimes(1);
    expect((outbox.write.mock.calls[0] as unknown[])[1]).toMatchObject({ eventType: PAYOUT_BATCH_EXPIRED_EVENT, payload: { makerUserId: 'maker1', payoutCount: 0 } });
  });

  const seedRows = [...SEED_NOTICES.matchAll(/\('payout\.batch_expired','(push|inapp)','(en|hi|gu)',NULL,'([^']*)','((?:[^']|'')*)',NULL,true\)/g)];
  const unq = (s: string) => s.replace(/''/g, "'");
  it('the seed carries six rows (push + in-app × en / hi / gu), and each body is EXACTLY 0280\'s new words for its language', () => {
    expect(seedRows.map((m) => `${m[1]}/${m[2]}`).sort()).toEqual(['inapp/en', 'inapp/gu', 'inapp/hi', 'push/en', 'push/gu', 'push/hi']);
    for (const m of seedRows) {
      const mig = new RegExp(`\\('${m[2]}', '(?:[^']|'')*',\\n\\s+'((?:[^']|'')*)'\\)`).exec(M0280);
      expect([m[1], m[2], mig?.[1]]).toEqual([m[1], m[2], m[4]]);
    }
  });

  it('rendered for 0, 1 and 12 payouts, every language reads the count as a figure after a label — never "Its 0 payouts are back"', () => {
    for (const m of seedRows) {
      const t = NotificationTemplate.rehydrate({ id: 'x', eventCode: 'payout.batch_expired', channel: m[1] as never, languageCode: m[2], tenantId: null,
        subject: m[3], body: unq(m[4]), providerTemplateRef: null, isActive: true });
      for (const n of [0, 1, 12]) {
        const { body } = t.render({ executeOn: '07/12/2026', payoutCount: n });
        expect([m[2], n, body.includes(`: ${n}`)]).toEqual([m[2], n, true]);
        expect(body).not.toMatch(new RegExp(`(Its|इसके|તેની) ${n} `));
        expect(body).toContain('07/12/2026');
        expect(body).not.toMatch(/\{\{|amount|₹/);
      }
    }
  });

  it('0280 is words only: no grant, revoke, ALTER, CREATE (other than its ON COMMIT DROP temp table), trigger or flag write', () => {
    const code = M0280.split('\n').filter((l) => !l.trimStart().startsWith('--')).join('\n');
    expect(code).not.toMatch(/\bGRANT\b|\bREVOKE\b|ALTER TABLE|CREATE TRIGGER|CREATE (OR REPLACE )?FUNCTION|UPDATE feature_flags|INSERT INTO feature_flags/);
    expect(code.match(/CREATE TEMP TABLE/g)).toHaveLength(1);
    expect(code).toContain('ON COMMIT DROP');
    expect(code).not.toContain('payout.batch_items_released');
  });
});

// ---------------------------------------------------------------------------------------------------------------------------------------
// C-3
// ---------------------------------------------------------------------------------------------------------------------------------------
describe('PC-56 FOLLOW-25 · C-3 (F18-3) · a stall-released batch closes in the same tick, through the existing close', () => {
  const flagsOn = { isEnabled: jest.fn(async () => true) };
  const tickWith = (release: (t: string, id: string) => Promise<unknown>, closeFinished: jest.Mock) => {
    const order: string[] = [];
    const client = { query: jest.fn(async () => ({ rows: [] })), release: jest.fn() };
    const pool = { connect: jest.fn(async () => client) };
    const repo = { findStalledForRelease: jest.fn(async () => [{ id: 'b1', tenantId: 't1' }, { id: 'b2', tenantId: 't1' }, { id: 'b3', tenantId: 't2' }]) };
    const svc = { release: jest.fn(async (t: string, id: string) => { order.push(`release:${id}`); return release(t, id); }) };
    const batches = { closeFinished: jest.fn(async (...a: unknown[]) => { order.push('close'); return closeFinished(...a); }) };
    return { order, pool, batches, job: new PayoutBatchStallReleaseJob(pool as never, repo as never, svc as never, flagsOn as never, batches as never) };
  };

  it('the batches released from (and only those) go to closeFinished, on the same pool, AFTER every release', async () => {
    const h = tickWith(async (_t, id) => (id === 'b2' ? null : { batchId: id, released: ['p'] }), jest.fn(async () => ({ examined: 2, closed: 1, left: { items_in_flight: 1 } })));
    const r = await h.job.run();
    expect(h.order).toEqual(['release:b1', 'release:b2', 'release:b3', 'close']);
    expect(h.batches.closeFinished.mock.calls).toEqual([[h.pool, 2, ['b1', 'b3']]]);
    expect(r).toMatchObject({ batches: 2, released: 2, unchanged: 1, closed: 1 });
  });

  it('nothing released → no close call', async () => {
    const h = tickWith(async () => null, jest.fn());
    expect((await h.job.run()).closed).toBe(0);
    expect(h.batches.closeFinished).not.toHaveBeenCalled();
  });

  it('a close failure never fails the tick (the execution tick\'s close finishes it)', async () => {
    const h = tickWith(async (_t, id) => ({ batchId: id, released: ['p'] }), jest.fn(async () => { throw new Error('connection lost'); }));
    const r = await h.job.run();
    expect(r).toMatchObject({ batches: 3, released: 3, closed: 0, failed: 0 });
  });

  describe('closeFinished(pool, limit, only): the SAME lock → verdict → close, for the named batches; no candidate query', () => {
    const dbNow = new Date('2026-12-05T06:00:00Z');
    const harness = (statuses: Record<string, string[]>) => {
      const batches: Record<string, PayoutBatch> = {};
      for (const id of Object.keys(statuses)) batches[id] = PayoutBatch.rehydrate({ id, tenantId: 't1', batchType: 'settlement', totalMinor: 0n, count: 2, status: 'approved', executedAt: null, createdAt: dbNow });
      const repo = {
        closeCandidates: jest.fn(async () => ['zzz']),
        lockForClose: jest.fn(async (_tx: unknown, id: string) => (batches[id] ? { batch: batches[id], batchType: 'settlement', executeAt: new Date(dbNow.getTime() - 80 * H), dbNow } : null)),
        itemsForClose: jest.fn(async (_tx: unknown, id: string) => ({ statuses: statuses[id], settledMinor: 700n })),
        update: jest.fn(async () => undefined),
      };
      const publisher = { batchExecuted: jest.fn(async () => undefined) };
      const client = { query: jest.fn(async () => ({})), release: jest.fn() };
      const pool = { connect: jest.fn(async () => client) };
      return { repo, publisher, pool, batches, s: new PayoutBatchService({ inc: jest.fn(), observe: jest.fn() } as never, repo as never, publisher as never) };
    };
    it('a released batch with nothing unsettled closes (Σ success); one with a queued item left does not; the candidate query is not run', async () => {
      const h = harness({ done: ['success'], waiting: ['success', 'queued'] });
      expect(await h.s.closeFinished(h.pool as never, 2, ['done', 'waiting'])).toEqual({ examined: 2, closed: 1, left: { items_in_flight: 1 } });
      expect(h.repo.closeCandidates).not.toHaveBeenCalled();
      expect([h.batches.done.status, h.batches.done.toProps().totalMinor, h.batches.waiting.status]).toEqual(['executed', 700n, 'approved']);
      expect(h.publisher.batchExecuted).toHaveBeenCalledTimes(1);
    });
    it('without `only` it is the candidate pass, exactly as before', async () => {
      const h = harness({ zzz: ['success'] });
      expect(await h.s.closeFinished(h.pool as never)).toEqual({ examined: 1, closed: 1, left: {} });
      expect(h.repo.closeCandidates).toHaveBeenCalledWith(expect.anything(), 50);
    });
    it('a named batch already closed (another close got it) is not moved again', async () => {
      const h = harness({ done: ['success'] });
      await h.s.closeFinished(h.pool as never, 1, ['done']);
      expect(await h.s.closeFinished(h.pool as never, 1, ['done'])).toEqual({ examined: 1, closed: 0, left: { not_executable: 1 } });
      expect(h.publisher.batchExecuted).toHaveBeenCalledTimes(1);
    });
  });
});
