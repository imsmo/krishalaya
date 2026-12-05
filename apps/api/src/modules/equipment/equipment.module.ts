// modules/equipment/equipment.module.ts
// Equipment & CHC (PRD M20): the farm-machinery RENTAL marketplace. An equipment owner / Custom Hiring
// Centre lists assets + rate cards; a renter requests a job, the owner quotes a deposit, the renter
// confirms (the advance is ESCROWED), the operator starts the meter (OTP-gated), completes with measured
// usage, and the owner SETTLES — the escrow is released to the owner, any shortfall collected from the
// renter, any unused hold refunded — all zero-sum, idempotent via the wallet boundary (Law 2). Gated by
// the `equipment` feature flag (default OFF).
//
// SCOPE (this build): equipment assets + per-asset rate cards + rental bookings (escrow hold → OTP start →
// usage-metered completion → escrow release/refund/collect settlement) + the confirm-timeout job.
// DEFERRED (schema in 0010, not wired): DRONES (registrations / pilots / flights, DGCA DigitalSky + RPL
// expiry jobs + no-fly/weather pre-flight gate), GPS area-trace (±2%) precise billing,
// operator-pool integration (operator_user_id from labour), and the payments payout/intent linkage
// (settlement here moves in-platform wallet balances).
// [PC-56 OPS-4a — CORRECTED, survey C-8] maintenance logs are wired (PC-54 W54-12: MaintenanceService below).
import { MaintenanceService } from './services/maintenance.service';
import { MaintenanceRepository } from './repositories/maintenance.repository';
import { Inject, Module, OnModuleInit } from '@nestjs/common';
import { SCHEDULED_JOB_REGISTRY, ScheduledJobRegistry } from '../../core/jobs/scheduled-job.registry';
import { cadenceOf } from '../../core/jobs/clock-cadence';
import { FlagsService } from '../../core/feature-flags/flags.service';
import { BookingConfirmTimeoutClock } from './jobs/booking-confirm-timeout.job';
import { EquipmentController } from './controllers/v1/equipment.controller';
import { RentalsController } from './controllers/v1/rentals.controller';
import { EquipmentAssetService } from './services/equipment-asset.service';
import { EquipmentRateService } from './services/equipment-rate.service';
import { EquipmentBookingService } from './services/equipment-booking.service';
import { EquipmentAssetRepository } from './repositories/equipment-asset.repository';
import { EquipmentRateRepository } from './repositories/equipment-rate.repository';
import { EquipmentBookingRepository } from './repositories/equipment-booking.repository';

// [PC-56 OPS-4a — CORRECTED, survey C-7] The confirm-timeout job (jobs/booking-confirm-timeout.job.ts) takes a Pool and is NOT
// instantiated anywhere (apps/worker does not construct it), and 0079 revokes every privilege on equipment_bookings from kv_relay —
// so un-confirmed hires never expire today. It stays out of DI until a process that holds the grant runs it (OPS4-B15).
// [PC-56 FOLLOW-10b P-3 — OPS4-B15 closed, DARK] 0267 grants kv_relay SELECT on the five columns the claim reads, and the job is now a
// registered `ScheduledJob` (`BookingConfirmTimeoutClock`, the cadence table's `equipment-booking-confirm-timeout`, every 15 min) on the
// runner's kv_relay pool — behind `equipment_booking_timeout` (0267, OFF): while OFF it reads the flag and nothing else.
@Module({
  controllers: [EquipmentController, RentalsController],
  providers: [EquipmentAssetService, EquipmentRateService, EquipmentBookingService, EquipmentAssetRepository, EquipmentRateRepository, EquipmentBookingRepository, MaintenanceService, MaintenanceRepository,
    { provide: BookingConfirmTimeoutClock,
      useFactory: (repo: EquipmentBookingRepository, svc: EquipmentBookingService, flags: FlagsService) =>
        new BookingConfirmTimeoutClock(cadenceOf('equipment-booking-confirm-timeout'), repo, svc, flags),
      inject: [EquipmentBookingRepository, EquipmentBookingService, FlagsService] },
  ],
  exports: [EquipmentAssetService, EquipmentRateService, EquipmentBookingService],
})
export class EquipmentModule implements OnModuleInit {
  constructor(
    @Inject(SCHEDULED_JOB_REGISTRY) private readonly jobs: ScheduledJobRegistry,
    private readonly confirmTimeout: BookingConfirmTimeoutClock,
  ) {}
  onModuleInit(): void { this.jobs.register(this.confirmTimeout); }
}
