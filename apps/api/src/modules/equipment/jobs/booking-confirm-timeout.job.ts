// modules/equipment/jobs/booking-confirm-timeout.job.ts
// Worker job (kv_relay): cancel rental bookings left un-confirmed past their scheduled time (requested|
// quoted → cancelled). No escrow is held before confirmation, so nothing to refund. Claims across tenants,
// bounded per tick; each timeout() is idempotent. Mirrors the other expiry jobs.
//
// PC-56 FOLLOW-10b P-3 (FOLLOW-7 S-3, OPS4-B15) · BUILT, DARK, BEHIND `equipment_booking_timeout` (0267, seeded OFF). NOT MONEY, RE-CHECKED:
//   • escrow is held only from `confirmed` (equipment-booking.state.ts `holdsEscrow`: confirmed | in_progress | completed); this job claims
//     only `requested` | `quoted`, and `EquipmentBookingService.timeout` re-reads the row FOR UPDATE inside the organisation's own
//     transaction and does nothing unless it is still `requested` | `quoted`. It calls no wallet, writes no payment and moves no money:
//     the cancel goes through the entity's `cancel('confirm_timeout')` → `assertTransition` (Law 5), the row update, and the
//     `equipment.booking_cancelled` outbox event (Law 4), all as kv_app.
//   • It was "NOT a DI provider — instantiated by apps/worker": nothing ever did, and kv_relay held nothing on equipment_bookings (0079),
//     so un-confirmed hires never timed out. `BookingConfirmTimeoutClock` below is registered (equipment.module.ts) at the cadence table's
//     `equipment-booking-confirm-timeout` row (every 15 min), on the runner's kv_relay pool; 0267 grants kv_relay SELECT on exactly the
//     five columns `findDueToTimeout` reads.
//   • THE FLAG IS READ FIRST: OFF ⇒ no connection, no query on equipment_bookings, and the clock says "skipped: equipment_booking_timeout OFF".
//   • The claim no longer takes `FOR UPDATE … SKIP LOCKED`: that lock was released at the claim's COMMIT, before any booking was touched
//     (the real lock is `getForUpdate` inside `timeout()`), and holding it would need an UPDATE privilege kv_relay has no use for.
import { Logger } from '@nestjs/common';
import type { Pool } from 'pg';
import { TxContext } from '../../../core/database/unit-of-work';
import { FlagsService } from '../../../core/feature-flags/flags.service';
import { ScheduledJob } from '../../../core/jobs/scheduled-job';
import { EquipmentBookingRepository } from '../repositories/equipment-booking.repository';
import { EquipmentBookingService } from '../services/equipment-booking.service';

export const BOOKING_CONFIRM_TIMEOUT_JOB = 'equipment-booking-confirm-timeout';
/** PC-56 FOLLOW-10b P-3: the kill-switch (0267, OFF). A platform flag, read without a tenant. */
export const EQUIPMENT_BOOKING_TIMEOUT_FLAG = 'equipment_booking_timeout';

export interface BookingConfirmTimeoutResult { switchedOff: boolean; cancelled: number; failed: number }

export class BookingConfirmTimeoutJob {
  constructor(private readonly systemPool: Pool, private readonly repo: EquipmentBookingRepository, private readonly svc: EquipmentBookingService,
              private readonly flags: FlagsService) {}
  async run(limit = 200, now: Date = new Date()): Promise<BookingConfirmTimeoutResult> {
    if (!(await this.flags.isEnabled(EQUIPMENT_BOOKING_TIMEOUT_FLAG))) return { switchedOff: true, cancelled: 0, failed: 0 };
    const client = await this.systemPool.connect();
    let due: Array<{ id: string; tenantId: string }> = [];
    try {
      await client.query('BEGIN');
      const tx: TxContext = { query: (sql, params) => client.query(sql, params as any) as any, tenantId: '', userId: 'system' };
      due = await this.repo.findDueToTimeout(tx, now, limit);
      await client.query('COMMIT');
    } catch (e) { await client.query('ROLLBACK').catch(() => undefined); throw e; } finally { client.release(); }
    let cancelled = 0, failed = 0;
    for (const d of due) { try { await this.svc.timeout(d.tenantId, d.id); cancelled++; } catch { failed++; } }
    return { switchedOff: false, cancelled, failed };
  }
}

/** PC-56 FOLLOW-10b P-3: the job as a registered `ScheduledJob` (interval from the cadence table); `tick` is the testable seam. */
export class BookingConfirmTimeoutClock implements ScheduledJob {
  readonly name = BOOKING_CONFIRM_TIMEOUT_JOB;
  private readonly log = new Logger(BookingConfirmTimeoutClock.name);
  constructor(readonly intervalMs: number, private readonly repo: EquipmentBookingRepository, private readonly svc: EquipmentBookingService,
              private readonly flags: FlagsService) {}
  tick(pool: Pool, now: Date = new Date()): Promise<BookingConfirmTimeoutResult> {
    return new BookingConfirmTimeoutJob(pool, this.repo, this.svc, this.flags).run(undefined, now);
  }
  async run(pool: Pool): Promise<void> {
    const r = await this.tick(pool);
    if (r.switchedOff) this.log.log(`${this.name}: skipped: ${EQUIPMENT_BOOKING_TIMEOUT_FLAG} OFF`);
    else if (r.cancelled + r.failed > 0) this.log.log(`${this.name}: ${r.cancelled} un-confirmed hire(s) timed out, ${r.failed} failed`);
  }
}
