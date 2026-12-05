// modules/identity/identity.module.ts
// Wires the identity bounded context. Core auth/RBAC/audit services are provided
// globally by CoreModule and injected by token/class. Other modules depend only on
// the public services exported here (Law 11: never on repositories).
import { Inject, Module, OnModuleInit } from '@nestjs/common';
import { forwardRef } from '@nestjs/common';
import { TenancyModule } from '../tenancy/tenancy.module';
import { AppConfig } from '../../core/config/app-config';
import { SCHEDULED_JOB_REGISTRY, ScheduledJobRegistry } from '../../core/jobs/scheduled-job.registry';

// Controllers (HTTP edge)
import { AuthController } from './controllers/v1/auth.controller';
import { UsersController } from './controllers/v1/users.controller';
import { RolesController } from './controllers/v1/roles.controller';
import { OnboardingController } from './controllers/v1/onboarding.controller';
import { KycController } from './controllers/v1/kyc.controller';
import { KycDeskController } from './controllers/v1/kyc-desk.controller';
import { KycDeskService } from './services/kyc-desk.service';
import { KycDeskReadModel } from './read-models/kyc-desk.read-model';
import { KycDocumentExpiryJob } from './jobs/kyc-document-expiry.job';
import { KycDocumentExpiryCadenceJob } from './jobs/kyc-document-expiry.cadence-job';
import { UiMessageRepository } from '../../core/i18n/ui-message.repository';
import { MediaModule } from '../../core/media/media.module';
import { AddressesController } from './controllers/v1/addresses.controller';
import { BankAccountsController } from './controllers/v1/bank-accounts.controller';
import { ConsentsController } from './controllers/v1/consents.controller';
// PC-56 KYC-1b · the identity vendor's callback (hint only), the ₹1 bank check, its name-mismatch desk and its poll fallback.
import { IdentityCallbacksController } from './controllers/v1/identity-callbacks.controller';
import { BankChecksDeskController } from './controllers/v1/bank-checks-desk.controller';
import { fundAccountValidatorProvider } from './gateway/fund-account-validation.provider';
import { BankValidationRepository } from './repositories/bank-validation.repository';
import { BankValidationService } from './services/bank-validation.service';
import { BankValidationPollJob } from './jobs/bank-validation-poll.job';
import { PayoutProviderForgetJob } from './jobs/payout-provider-forget.job';
import { fundAccountDeactivatorProvider } from './gateway/fund-account-deactivation.provider';
import { FUND_ACCOUNT_DEACTIVATOR, FundAccountDeactivator } from './gateway/fund-account-deactivation.port';
import { METRICS, Metrics } from '../../core/observability/metrics';
import { FAV_WEBHOOK_EVENTS, favWebhookDelegate } from './events/handlers/fund-account-validation.webhook';
import { RAZORPAYX_EVENT_REGISTRY, RazorpayxEventRegistry } from '../../core/webhooks/razorpayx-event.registry';

// Services
import { AuthService } from './services/auth.service';
import { UserService } from './services/user.service';
import { UserTenantRoleService } from './services/user-tenant-role.service';
import { OnboardingService } from './services/onboarding.service';
import { RoleService } from './services/role.service';
import { PermissionService } from './services/permission.service';
import { KycDocumentService } from './services/kyc-document.service';
import { EkycService } from './services/ekyc.service';
import { BusinessKycService } from './services/business-kyc.service';
import { ekycProviderProvider } from './gateway/ekyc-provider.provider';
import { KycSpendService, KYC_SPEND_GATE } from './services/kyc-spend.service';
import { fundAccountTokeniserProvider } from './gateway/fund-account-tokeniser.provider';
import { AddressService } from './services/address.service';
import { BankAccountService } from './services/bank-account.service';
import { ConsentService } from './services/consent.service';
import { SessionService } from './services/session.service';
import { PrivacyService } from './services/privacy.service';
import { ChangePhoneService } from './services/change-phone.service';
import { PrivacyController } from './controllers/v1/privacy.controller';

// Repositories
import { MemberRosterReadModel } from './read-models/member-roster.read-model';
import { MemberDetailReadModel } from './read-models/member-detail.read-model';
import { MemberPiiService } from './services/member-pii.service';
import { MemberSuspensionService } from './services/member-suspension.service';
import { Farmer360Service } from './services/farmer-360.service';
import { Farmer360ReadModel } from './read-models/farmer-360.read-model';
import { MemberBulkApplier } from './bulk/member-bulk-applier';
import { BULK_APPLIER_REGISTRY, BulkApplierRegistry } from '../../core/bulk/bulk-applier.registry';
import { MemberSuspensionRepository } from './repositories/member-suspension.repository';
import { MemberRosterController } from './controllers/v1/member-roster.controller';
import { UserRepository } from './repositories/user.repository';
import { RoleRepository } from './repositories/role.repository';
import { PermissionRepository } from './repositories/permission.repository';
import { UserTenantRoleRepository } from './repositories/user-tenant-role.repository';
import { KycDocumentRepository } from './repositories/kyc-document.repository';
import { BusinessKycRepository } from './repositories/business-kyc.repository';
import { EkycSessionRepository } from './repositories/ekyc-session.repository';
import { AddressRepository } from './repositories/address.repository';
import { BankAccountRepository } from './repositories/bank-account.repository';
import { DeviceRepository } from './repositories/device.repository';
import { SessionRepository } from './repositories/session.repository';
import { LoginEventRepository } from './repositories/login-event.repository';
import { ConsentRepository } from './repositories/consent.repository';
import { DataSubjectRequestRepository } from './repositories/data-subject-request.repository';
import { RiskScoreRepository } from './repositories/risk-score.repository';

// Event handlers + jobs (run in worker; registered so DI resolves their deps)
import { OrderCompletedHandler } from './events/handlers/order-completed.handler';
import { DisputeResolvedHandler } from './events/handlers/dispute-resolved.handler';
import { KycExpiryRemindersJob } from './jobs/kyc-expiry-reminders.job';
import { KycExpiryRemindersCadenceJob } from './jobs/kyc-expiry-reminders.cadence-job';
import { DpdpErasureCoolingJob } from './jobs/dpdp-erasure-cooling.job';
import { RiskScoreRecomputeJob } from './jobs/risk-score-recompute.job';
// PC-56 TENANT-13b · desks (F-18): the board, proposals (maker ≠ checker by trigger), members, and the 7-day expiry.
import { DesksController } from './controllers/v1/desks.controller';
import { DeskService } from './services/desk.service';
import { DeskRepository } from './repositories/desk.repository';
import { DeskProposalsExpiryJob } from './jobs/desk-proposals-expiry.job';
import { UNIT_OF_WORK, UnitOfWork } from '../../core/database/unit-of-work';
// PC-56 TENANT-SW-c · the verification desk's take-next + recusal, the team (seats, invites, overrides, removal), 2FA for staff.
import { KycQueueController } from './controllers/v1/kyc-queue.controller';
import { MeSecurityController } from './controllers/v1/me-security.controller';
import { TeamController } from './controllers/v1/team.controller';
import { VerificationTeamRepository } from './repositories/verification-team.repository';
import { KycQueueService } from './services/kyc-queue.service';
import { ConflictService } from './services/conflict.service';
import { TeamService } from './services/team.service';
import { TwoFactorService } from './services/two-factor.service';
import { KycClaimsExpiryJob } from './jobs/kyc-claims-expiry.job';
import { StaffInvitedHandler } from './events/handlers/staff-invited.handler';
import { ErasureReadyHandler } from './events/handlers/erasure-ready.handler';
import { OUTBOX_HANDLER_REGISTRY } from '../../core/outbox/event-envelope';
import { OutboxHandlerRegistry } from '../../core/outbox/outbox.dispatcher';
import { SMS_SENDER, SmsSender } from '../../core/auth/otp.service';
import { resolveKek } from '../../core/secrets/secret-envelope';
// PC-56 STORE-4a · B2 (founder D2): the PERSONAL dataset `identity.dpdp_person` on the export plane — "Download my data".
import { DpdpPersonDataset } from './exports/dpdp-person.producer';
import { DATASET_REGISTRY, DatasetRegistry } from '../../core/exports-plane/dataset.registry';

@Module({
  // PC-56 TENANT-4d-1: UserTenantRoleService asks tenancy's PUBLIC PlanUsageService whether a seat is free
  // before attaching a NEW member (W118's "at 100% new additions pause"). Module blueprint: a module may use
  // another's public service, never its repositories. forwardRef because TenancyModule's signup path already
  // reaches back into identity's AuthService (see the note below), so the two are mutually dependent.
  imports: [forwardRef(() => TenancyModule), MediaModule],   // PC-56 TENANT-9a: the reveal mints core/media's signed read
  controllers: [AuthController, UsersController, RolesController, OnboardingController, KycController, KycDeskController, AddressesController, BankAccountsController, ConsentsController, PrivacyController, MemberRosterController, DesksController,
    KycQueueController, MeSecurityController, TeamController, IdentityCallbacksController, BankChecksDeskController],
  providers: [
    AuthService, UserService, UserTenantRoleService, OnboardingService, RoleService, PermissionService,
    KycDocumentService, EkycService, BusinessKycService, AddressService, BankAccountService, ConsentService, SessionService, PrivacyService, ChangePhoneService,
    ekycProviderProvider,
    KycSpendService, { provide: KYC_SPEND_GATE, useExisting: KycSpendService },   // PC-56 KYC-1a (D-2, E-10)
    fundAccountTokeniserProvider,
    fundAccountValidatorProvider, BankValidationRepository, BankValidationService,   // PC-56 KYC-1b (E-3)
    { provide: BankValidationPollJob, inject: [BankValidationService], useFactory: (s: BankValidationService) => new BankValidationPollJob(5 * 60_000, s) },
    // PC-56 KYC-1c (D-18): an erased person's RazorpayX fund accounts are deactivated (documented PATCH); the contact is refused by name
    fundAccountDeactivatorProvider,
    { provide: PayoutProviderForgetJob, inject: [FUND_ACCOUNT_DEACTIVATOR, METRICS],
      useFactory: (d: FundAccountDeactivator, m: Metrics) => new PayoutProviderForgetJob(5 * 60_000, d, m) },
    MemberRosterReadModel, MemberDetailReadModel, MemberPiiService,
    MemberSuspensionService, MemberSuspensionRepository,
    Farmer360Service, Farmer360ReadModel,
    MemberBulkApplier,
    UserRepository, RoleRepository, PermissionRepository, UserTenantRoleRepository, KycDocumentRepository, BusinessKycRepository, EkycSessionRepository,
    AddressRepository, BankAccountRepository, DeviceRepository, SessionRepository, LoginEventRepository,
    ConsentRepository, DataSubjectRequestRepository, RiskScoreRepository,
    OrderCompletedHandler, DisputeResolvedHandler,
    KycExpiryRemindersJob, DpdpErasureCoolingJob, RiskScoreRecomputeJob,
    // PC-56 TENANT-9a · the KYC desk, its read model, the words its notices carry, and the expiry job (F-3).
    KycDeskService, KycDeskReadModel, UiMessageRepository, KycDocumentExpiryJob,
    DeskService, DeskRepository,
    VerificationTeamRepository, KycQueueService, ConflictService, TeamService, TwoFactorService,
    DpdpPersonDataset,
    { provide: KycClaimsExpiryJob, inject: [KycQueueService], useFactory: (q: KycQueueService) => new KycClaimsExpiryJob(60_000, q) },
    { provide: DeskProposalsExpiryJob, inject: [UNIT_OF_WORK, DeskRepository, DeskService],
      useFactory: (u: UnitOfWork, r: DeskRepository, s: DeskService) => new DeskProposalsExpiryJob(60 * 60_000, u, r, s) },
    {
      provide: KycDocumentExpiryCadenceJob,
      useFactory: (config: AppConfig, job: KycDocumentExpiryJob) => new KycDocumentExpiryCadenceJob(config.jobs.kycExpiryReminders.intervalMs, job),
      inject: [AppConfig, KycDocumentExpiryJob],
    },
    {
      // KV-BL-P0-9-follow-on: the nightly KYC-expiry-reminders cadence job (core/jobs/jobs.runner.ts
      // hosts it; this factory just supplies the configured interval — see AppConfig.jobs.kycExpiryReminders).
      // Mirrors PaymentsModule's SettlementStatementsCadenceJob provider exactly.
      provide: KycExpiryRemindersCadenceJob,
      useFactory: (config: AppConfig, job: KycExpiryRemindersJob) =>
        new KycExpiryRemindersCadenceJob(config.jobs.kycExpiryReminders.intervalMs, job),
      inject: [AppConfig, KycExpiryRemindersJob],
    },
  ],
  // public surface for other modules (Law 11): services + cross-module event handlers + jobs
  exports: [
    // PC-56 TENANT-1d-3a: TenancyModule's self-serve signup opens the first session through AuthService rather than
    // minting tokens a second way.
    AuthService, UserRepository,
    // PC-56 PARTNER-0: the partner console's people enrol / confirm TOTP through the SAME per-person service (partner-realm unit of work).
    TwoFactorService,
    UserService, ConsentService, UserTenantRoleService, RoleService, PermissionService, KycDocumentService,
    OrderCompletedHandler, DisputeResolvedHandler,
    KycExpiryRemindersJob, DpdpErasureCoolingJob, RiskScoreRecomputeJob,
  ],
})
export class IdentityModule implements OnModuleInit {
  constructor(
    @Inject(SCHEDULED_JOB_REGISTRY) private readonly jobRegistry: ScheduledJobRegistry,
    private readonly config: AppConfig,
    private readonly kycExpiryRemindersCadenceJob: KycExpiryRemindersCadenceJob,
    private readonly kycDocumentExpiryCadenceJob: KycDocumentExpiryCadenceJob,
    @Inject(BULK_APPLIER_REGISTRY) private readonly bulkRegistry: BulkApplierRegistry,
    private readonly memberApplier: MemberBulkApplier,
    private readonly deskExpiry: DeskProposalsExpiryJob,
    private readonly claimsExpiry: KycClaimsExpiryJob,
    @Inject(OUTBOX_HANDLER_REGISTRY) private readonly outboxHandlers: OutboxHandlerRegistry,
    @Inject(UNIT_OF_WORK) private readonly uow: UnitOfWork,
    private readonly teamRepo: VerificationTeamRepository,
    private readonly ui: UiMessageRepository,
    @Inject(SMS_SENDER) private readonly sms: SmsSender,
    @Inject(DATASET_REGISTRY) private readonly datasets: DatasetRegistry,
    private readonly dpdpPersonDataset: DpdpPersonDataset,
    private readonly bankValidationPoll: BankValidationPollJob,
    private readonly payoutProviderForget: PayoutProviderForgetJob,
    private readonly bankValidation: BankValidationService,
    @Inject(RAZORPAYX_EVENT_REGISTRY) private readonly razorpayxEvents: RazorpayxEventRegistry,
  ) {}
  onModuleInit(): void {
    // per-job env gate (KYC_EXPIRY_JOB_ENABLED), independent of the runner-wide JOBS_ENABLED kill-switch
    if (this.config.jobs.kycExpiryReminders.enabled) this.jobRegistry.register(this.kycExpiryRemindersCadenceJob);
    // PC-56 TENANT-9a (F-3): `expired` is WRITTEN — the same env gate as the reminders (one KYC clock, one switch).
    if (this.config.jobs.kycExpiryReminders.enabled) this.jobRegistry.register(this.kycDocumentExpiryCadenceJob);
    // PC-56 TENANT-1b-4: the 'members' importer W156 needs. Registered here in the module that OWNS users and roles —
    // core/bulk stays generic plumbing and never learns what a member is (the same contract catalogue's 'products'
    // applier follows). Before this line, `importType: 'members'` was a 422 and the whole screen pointed at nothing.
    this.bulkRegistry.register(this.memberApplier);
    // PC-56 TENANT-13b: a desk proposal nobody confirmed in 7 days expires (registered unconditionally, the 11b pattern).
    this.jobRegistry.register(this.deskExpiry);
    // PC-56 TENANT-SW-c (A2): a take-next claim left past its 15 minutes goes back to the queue (registered unconditionally, every minute).
    this.jobRegistry.register(this.claimsExpiry);
    // PC-56 TENANT-SW-c (B2): the staff-invite SMS (tenancy.staff_invited) — its table work in a kv_app UoW (HOTFIX-2 gate case).
    // PC-56 STORE-4a · B2 (founder D2): the DPDP export's personal dataset — readable by its requester only, not behind `tenant_exports`.
    this.datasets.register(this.dpdpPersonDataset);
    this.outboxHandlers.register(new StaffInvitedHandler(this.uow, this.teamRepo, this.ui, this.sms,
      resolveKek(this.config.webhookSigningKek, this.config.isProd), this.config.tenantConsoleBaseUrl));
    // PC-56 DPDP-1: the DPDP erasure executor (identity.erasure_ready) — registered unconditionally: a statutory right has no
    // kill-switch (0214/0223 precedent). All its table work is behind migration 0245's SECURITY DEFINER wall (kv_relay: EXECUTE only).
    this.outboxHandlers.register(new ErasureReadyHandler());
    // PC-56 KYC-1b (E-3): the ₹1 check's webhook rides the ONE signed RazorpayX path (payments verifies, identity applies), and a
    // check no webhook answered is fetched by id after `kyc.bank_validation.poll_after_minutes` (registered unconditionally; with the
    // `kyc_bank_validation` switch OFF nothing is ever `created`, so the sweep finds nothing).
    const delegate = favWebhookDelegate(this.bankValidation);
    for (const e of FAV_WEBHOOK_EVENTS) this.razorpayxEvents.register(e, delegate);
    this.jobRegistry.register(this.bankValidationPoll);
    // PC-56 KYC-1c (D-18): the payout provider forgets an erased person — registered unconditionally (a statutory right has no
    // kill-switch, the DPDP-1 precedent above). Rows exist only once an erasure ran; the sweep is bounded.
    this.jobRegistry.register(this.payoutProviderForget);
  }
}
