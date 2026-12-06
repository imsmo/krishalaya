// modules/payments/payments.module.ts
import { AppConfig } from '../../core/config/app-config';
// Money-IN vertical: payment intents + signed gateway webhooks → wallet ledger (via WALLET_SERVICE)
// + refunds. The gateway registry wires the deterministic sandbox (always) and Razorpay (when
// RAZORPAY_* env is configured); the default provider is config-driven so swapping PSP is config.
// Money movement itself lives in core/wallet (Law 2); this module never INSERTs ledger rows.
import { Inject, Module, OnModuleInit } from '@nestjs/common';
import { OUTBOX_HANDLER_REGISTRY } from '../../core/outbox/event-envelope';
import { OutboxHandlerRegistry } from '../../core/outbox/outbox.dispatcher';
import { SCHEDULED_JOB_REGISTRY, ScheduledJobRegistry } from '../../core/jobs/scheduled-job.registry';
import { SettlementStatementsCadenceJob } from './jobs/settlement-statements.cadence-job';
import { FlagsService } from '../../core/feature-flags/flags.service';
import { PayoutExecutionCadenceJob } from './jobs/payout-execution.cadence-job';
import { PaymentsController } from './controllers/v1/payments.controller';
import { PaymentWebhooksController } from './controllers/v1/payment-webhooks.controller';
import { PayoutsController } from './controllers/v1/payouts.controller';
import { PaymentService } from './services/payment.service';
import { PayoutService } from './services/payout.service';
import { PaymentRepository } from './repositories/payment.repository';
// S6 device-test P0: PaymentService.createIntent validates order references (existence, buyer
// ownership, payable state, exact amount) BEFORE creating a real gateway order — a plain provider,
// NOT an OrdersModule import: OrdersModule already imports PaymentsModule (for ChargePricingService
// etc.), so the reverse module import would cycle. OrderRepository's only dependency, READ_REPLICA,
// is provided by the @Global() CoreModule, so this resolves cleanly without importing OrdersModule.
import { OrderRepository } from '../orders/repositories/order.repository';
// DEV-27 (Q23): DocumentPdfService needs TenantService (never TenantRepository directly, per Law 11 —
// same precedent as MandateService above) to read the tenant's own brand name for the billing-document
// header badge. TenancyModule has no `imports` of its own (verified), so this creates no module cycle.
import { TenancyModule } from '../tenancy/tenancy.module';
import { PayoutRepository } from './repositories/payout.repository';
import { CommissionRuleRepository } from './repositories/commission-rule.repository';
import { TaxRuleRepository } from './repositories/tax-rule.repository';
import { SettlementPricingService } from './services/settlement-pricing.service';
import { SettlementLineRepository } from './repositories/settlement-line.repository';
import { SettlementFundingRepository } from './repositories/settlement-funding.repository';
import { ResolutionMoneyService } from './services/resolution-money.service';
import { SettlementStatementRepository } from './repositories/settlement-statement.repository';
import { TradeInvoiceRepository } from './repositories/trade-invoice.repository';
import { SettlementStatementService } from './services/settlement-statement.service';
import { TradeInvoiceService } from './services/trade-invoice.service';
import { ChargeDefinitionRepository } from './repositories/charge-definition.repository';
import { ChargePricingService } from './services/charge-pricing.service';
import { DocumentPdfService } from './services/document-pdf.service';
import { MediaModule } from '../../core/media/media.module';
import { TradeInvoiceHandler } from './events/handlers/trade-invoice.handler';
import { SettlementStatementsController } from './controllers/v1/settlement-statements.controller';
import { InvoicesController } from './controllers/v1/invoices.controller';
import { CommissionRulesController } from './controllers/v1/commission-rules.controller';
import { CommissionRuleService } from './services/commission-rule.service';
// PC-56 TENANT-SW-a · commission proposals, the frozen snapshot, settlement holds / deferrals, the shared settlement core
import { CommissionRuleProposalRepository } from './repositories/commission-rule-proposal.repository';
import { CommissionSnapshotService } from './services/commission-snapshot.service';
import { SettlementHoldRepository } from './repositories/settlement-hold.repository';
import { SettlementHoldService } from './services/settlement-hold.service';
import { OrderSettlementService } from './services/order-settlement.service';
import { SettlementHoldReleasedHandler } from './events/handlers/settlement-hold-released.handler';
import { PROPOSAL_APPLIER_REGISTRY, ProposalApplierRegistry } from '../../core/jobs/proposal-applier.registry';
import { gatewayRegistryProvider, payoutGatewayProvider, mandateGatewayProvider } from './gateway/payment-gateways.provider';
import { OrderCompletedHandler } from './events/handlers/order-completed.handler';
import { DisputeResolvedHandler } from './events/handlers/dispute-resolved.handler';
import { ReturnRefundedHandler } from './events/handlers/return-refunded.handler';
import { OrderConfirmedInvoiceHandler } from './events/handlers/order-confirmed-invoice.handler';
import { OrderCancelledRefundHandler } from './events/handlers/order-cancelled-refund.handler';
import { InvoiceConsoleReadModel } from './read-models/invoice-console.read-model';
import { CreditNoteRepository } from './repositories/credit-note.repository';
import { CreditNoteService } from './services/credit-note.service';
import { Gstr1ExportService } from './services/gstr1-export.service';
import { ChargesController } from './controllers/v1/charges.controller';
import { ChargeChangeRepository } from './repositories/charge-change.repository';
import { ChargeChangeService } from './services/charge-change.service';
import { ChargeConsoleReadModel } from './read-models/charge-console.read-model';
// PC-56 TENANT-4a: the ORGANISATION's wallet (W143/W144) — the tenant's own three accounts, read for the
// first time. Separate from WalletController, which is the caller's personal wallet.
import { OrgWalletController } from './controllers/v1/org-wallet.controller';
import { OrgWalletReadModel } from './read-models/org-wallet.read-model';
import { AuditorLedgerReadModel } from './read-models/auditor-ledger.read-model';
import { OrgWalletExportService } from './services/org-wallet-export.service';
// PC-56 TENANT-4b: W145/W146 — the payout queue and the maker-checker gate over a run.
import { PayoutApprovalService } from './services/payout-approval.service';
import { PayoutBatchExpiryService } from './services/payout-batch-expiry.service';
import { PayoutBatchExpiryClock } from './jobs/payout-batch-expiry.job';
import { PayoutBatchStallReleaseService } from './services/payout-batch-stall-release.service';
import { PayoutBatchStallReleaseClock } from './jobs/payout-batch-stall-release.job';
import { PayoutReconciliationService } from './services/payout-reconciliation.service';
import { PayoutReconciliationClock } from './jobs/payout-reconciliation.job';
import { cadenceOf } from '../../core/jobs/clock-cadence';
import { RunBatchService } from './services/run-batch.service';
import { PayoutConsoleReadModel } from './read-models/payout-console.read-model';
// PC-56 TENANT-4c: W147/W148 — the settlement cycle that did not exist, and the statements it produces.
import { SettlementCyclesController } from './controllers/v1/settlement-cycles.controller';
import { SettlementCycleRepository } from './repositories/settlement-cycle.repository';
import { SettlementCycleService } from './services/settlement-cycle.service';
import { OrgStatementService } from './services/org-statement.service';
import { SettlementConsoleReadModel } from './read-models/settlement-console.read-model';
import { DisputesModule } from '../disputes/disputes.module';
import { PromotionsModule } from '../promotions/promotions.module';
import { BookingClockedOutHandler } from './events/handlers/booking-clocked-out.handler';
import { RazorpayPayoutWebhookHandler } from './events/handlers/razorpay-webhook.handler';
import { PaymentsPublisher } from './events/payments.publisher';
import { PayoutBatchRepository } from './repositories/payout-batch.repository';
import { PayoutBatchService } from './services/payout-batch.service';
import { WalletBalanceReadModel } from './read-models/wallet-balance.read-model';
import { WalletLedgerReadModel } from './read-models/wallet-ledger.read-model';
import { WalletInsightsReadModel } from './read-models/wallet-insights.read-model';
import { SavedInstrumentsReadModel } from './read-models/saved-instruments.read-model';
import { WalletController } from './controllers/v1/wallet.controller';
import { MandateService } from './services/mandate.service';
import { MandateExecutionService } from './services/mandate-execution.service';
import { MandateRepository } from './repositories/mandate.repository';
import { MandateExecutionRepository } from './repositories/mandate-execution.repository';
import { AutopayController } from './controllers/v1/autopay.controller';

@Module({
  // DisputesModule for RefundApprovalService — 0139's maker-checker plane, which 0140 widened to cover credit notes
  // (its PUBLIC service, never its repository; DisputesModule imports nothing, so there is no cycle).
  // PC-56 TENANT-10b: PromotionsModule for CouponMoneyService — the settlement handler's promotion top-up leg (F-2 / A2).
  // PromotionsModule imports nothing, so there is no cycle (OrdersModule imports both).
  imports: [MediaModule, TenancyModule, DisputesModule, PromotionsModule],   // MediaService for rendered statement/invoice PDFs; TenancyModule for TenantService (DEV-27 Q23 badge)
  controllers: [PaymentsController, PaymentWebhooksController, PayoutsController, SettlementStatementsController, InvoicesController, ChargesController, CommissionRulesController, WalletController, OrgWalletController, SettlementCyclesController, AutopayController],
  providers: [
    PaymentService,
    PayoutService,
    CommissionRuleService,
    CommissionRuleProposalRepository, CommissionSnapshotService, SettlementHoldRepository, SettlementHoldService, OrderSettlementService, SettlementHoldReleasedHandler,
    DocumentPdfService,
    PaymentRepository,
    OrderRepository,
    PayoutRepository,
    CommissionRuleRepository,
    TaxRuleRepository,
    SettlementPricingService,
    SettlementLineRepository,
    ResolutionMoneyService,        // PC-56 HOTFIX-7 · D3: the dispute / return refund's money, one place (refund to source + clawback + remainder)
    SettlementFundingRepository,   // PC-56 HOTFIX-7 · B1 / B3: escrow funding + the organisation's country (kv_app reads before any settlement leg)
    SettlementStatementRepository,
    TradeInvoiceRepository,
    SettlementStatementService,
    TradeInvoiceService,
    ChargeDefinitionRepository,
    ChargePricingService,
    OrderCompletedHandler,
    TradeInvoiceHandler,
    DisputeResolvedHandler,
    ReturnRefundedHandler,
    OrderConfirmedInvoiceHandler,
    // PC-56 STORE-2c · B2 (founder D3): a cancelled, paid order is refunded to source automatically, once
    OrderCancelledRefundHandler,
    InvoiceConsoleReadModel,
    CreditNoteRepository,
    CreditNoteService,
    Gstr1ExportService,
    ChargeChangeRepository,
    ChargeChangeService,
    ChargeConsoleReadModel,
    OrgWalletReadModel,
    // PC-56 TENANT-9c · the auditor's ledger funnel (W200/W436/`ledger.entries`), exported for the auditor realm only.
    AuditorLedgerReadModel,
    OrgWalletExportService,
    PayoutApprovalService,
    RunBatchService,
    PayoutBatchExpiryService,   // PC-56 FOLLOW-17b E-1
    PayoutBatchStallReleaseService,   // PC-56 FOLLOW-18 D-1
    PayoutReconciliationService,      // PC-56 FOLLOW-19 R-2
    PayoutConsoleReadModel,
    SettlementCycleRepository,
    SettlementCycleService,
    OrgStatementService,
    SettlementConsoleReadModel,
    BookingClockedOutHandler,
    RazorpayPayoutWebhookHandler,
    PaymentsPublisher,
    PayoutBatchRepository,
    PayoutBatchService,
    WalletBalanceReadModel,
    WalletLedgerReadModel,
    WalletInsightsReadModel,
    SavedInstrumentsReadModel,
    MandateService,
    MandateExecutionService,
    MandateRepository,
    MandateExecutionRepository,
    // [DEV-31] the three PSP-selection factories (mandate/gateway-registry/payout) were extracted verbatim into
    // gateway/payment-gateways.provider.ts so config-driven driver selection is independently unit-testable
    // (see __tests__/payment-gateways.provider.spec.ts) — no behavior change from the prior inline objects.
    mandateGatewayProvider,
    gatewayRegistryProvider,
    payoutGatewayProvider,
    {
      // KV-BL-P0-9-follow-on: the nightly settlement-statements cadence job (core/jobs/jobs.runner.ts
      // hosts it; this factory just supplies the configured interval — see AppConfig.jobs.settlementStatements).
      provide: SettlementStatementsCadenceJob,
      // PC-56 FOLLOW-11 R-3: FlagsService so the run skips a tenant whose `settlement_cycles` is ON (one owner per line).
      useFactory: (config: AppConfig, lines: SettlementLineRepository, statements: SettlementStatementService, flags: FlagsService) =>
        new SettlementStatementsCadenceJob(config.jobs.settlementStatements.intervalMs, lines, statements, flags),
      inject: [AppConfig, SettlementLineRepository, SettlementStatementService, FlagsService],
    },
    {
      // S5 REVIEW P0: the (previously-registered-nowhere) payout-disbursement cadence job — every 5 min
      // by default (core/jobs/jobs.runner.ts hosts it; this factory just supplies the configured
      // interval + batch size — see AppConfig.jobs.payoutExecution).
      provide: PayoutExecutionCadenceJob,
      // PC-56 FOLLOW-1a: + the batch close after each tick (PayoutBatchService.closeFinished — bookkeeping, never money).
      useFactory: (config: AppConfig, repo: PayoutRepository, payouts: PayoutService, batches: PayoutBatchService) =>
        new PayoutExecutionCadenceJob(config.jobs.payoutExecution.intervalMs, repo, payouts, config.jobs.payoutExecution.batchSize, batches),
      inject: [AppConfig, PayoutRepository, PayoutService, PayoutBatchService],
    },
    {
      // PC-56 FOLLOW-17b E-1 (MONEY-ADJACENT, Law 9; 0274): the payout-batch expiry clock at the cadence table's row — registered always,
      // dark behind `payout_batch_expiry` (OFF: it reads the flag first and runs no query).
      provide: PayoutBatchExpiryClock,
      useFactory: (repo: PayoutBatchRepository, svc: PayoutBatchExpiryService, flags: FlagsService) =>
        new PayoutBatchExpiryClock(cadenceOf('payout-batch-expiry'), repo, svc, flags),
      inject: [PayoutBatchRepository, PayoutBatchExpiryService, FlagsService],
    },
    {
      // PC-56 FOLLOW-18 D-1 (MONEY TERRITORY, Law 9; 0275): the stall-release clock at the cadence table's row — registered always, dark
      // behind `payout_batch_stall_release` (OFF: it reads the flag first and runs no query).
      provide: PayoutBatchStallReleaseClock,
      // PC-56 FOLLOW-25 C-3: + the EXISTING close (PayoutBatchService.closeFinished) for the batches a tick released from.
      useFactory: (repo: PayoutBatchRepository, svc: PayoutBatchStallReleaseService, flags: FlagsService, batches: PayoutBatchService) =>
        new PayoutBatchStallReleaseClock(cadenceOf('payout-batch-stall-release'), repo, svc, flags, batches),
      inject: [PayoutBatchRepository, PayoutBatchStallReleaseService, FlagsService, PayoutBatchService],
    },
    {
      // PC-56 FOLLOW-19 R-2 (MONEY TERRITORY, Law 9; no migration): the payout reconciliation clock at the cadence table's row — registered
      // always, dark behind `payout_reconciliation` (OFF: it reads the flag first, runs no query and calls no provider). READ ONLY at the provider.
      provide: PayoutReconciliationClock,
      useFactory: (repo: PayoutRepository, svc: PayoutReconciliationService, flags: FlagsService) =>
        new PayoutReconciliationClock(cadenceOf('payout-reconciliation'), repo, svc, flags),
      inject: [PayoutRepository, PayoutReconciliationService, FlagsService],
    },
  ],
  // MandateService added DEV-25/KV-BL-057 (§8 FLAGGED — payments-module gap fix): InsuranceModule needs it
  // for the auto-debit THIN LINK (linkAutopayMandate reads a mandate's status/purpose/owner via
  // MandateService.getById — the SERVICE, never MandateRepository directly, per Law 11). No behavior change
  // to MandateService itself.
  exports: [PaymentService, PayoutService, PayoutBatchService, ChargePricingService, WalletBalanceReadModel, MandateService, AuditorLedgerReadModel,
    // PC-56 TENANT-SW-a: checkout freezes the rule (orders); logistics holds / releases settlement (POD, COD shortfall)
    CommissionSnapshotService, SettlementHoldService],
})
export class PaymentsModule implements OnModuleInit {
  constructor(
    @Inject(OUTBOX_HANDLER_REGISTRY) private readonly registry: OutboxHandlerRegistry,
    @Inject(SCHEDULED_JOB_REGISTRY) private readonly jobRegistry: ScheduledJobRegistry,
    private readonly orderCompleted: OrderCompletedHandler,
    private readonly settlementHoldReleased: SettlementHoldReleasedHandler,
    @Inject(PROPOSAL_APPLIER_REGISTRY) private readonly appliers: ProposalApplierRegistry,
    private readonly commissionRules: CommissionRuleService,
    private readonly tradeInvoice: TradeInvoiceHandler,
    private readonly disputeResolved: DisputeResolvedHandler,
    private readonly returnRefunded: ReturnRefundedHandler,
    private readonly orderConfirmedInvoice: OrderConfirmedInvoiceHandler,
    private readonly orderCancelledRefund: OrderCancelledRefundHandler,
    private readonly bookingClockedOut: BookingClockedOutHandler,
    private readonly config: AppConfig,
    private readonly settlementStatementsCadenceJob: SettlementStatementsCadenceJob,
    private readonly payoutExecutionCadenceJob: PayoutExecutionCadenceJob,
    private readonly payoutBatchExpiryClock: PayoutBatchExpiryClock,
    private readonly payoutBatchStallReleaseClock: PayoutBatchStallReleaseClock,
    private readonly payoutReconciliationClock: PayoutReconciliationClock,
  ) {}
  onModuleInit(): void {
    this.registry.register(this.orderCompleted);   // settlement split + settlement line
    // PC-56 TENANT-SW-a: the last settlement hold released → settle the deferred completion (same settle:<order> key)
    this.registry.register(this.settlementHoldReleased);
    // PC-56 TENANT-SW-a · A3: confirmed commission proposals take effect at their IST midnight (+ member notice) on 13b's clock
    this.appliers.register(this.commissionRules);
    this.registry.register(this.tradeInvoice);     // buyer GST invoice (fan-out to the same event)
    this.registry.register(this.disputeResolved);  // dispute refund: escrow → buyer wallet (flag dispute_refunds)
    // PC-56 TENANT-3b: return refund: escrow → buyer wallet (flag dispute_refunds). `disputes.return_refunded` had
    // NO subscriber in any app before this line — a return reached 'refunded' and no money moved.
    this.registry.register(this.returnRefunded);
    // PC-56 TENANT-3c-1: the trade invoice is raised at CONFIRM (W151's own words, and the law's timing for goods).
    // `tradeInvoice` below stays registered on order_completed as the idempotent backstop.
    this.registry.register(this.orderConfirmedInvoice);
    // PC-56 STORE-2c · B2 (founder D3): orders.order_cancelled → the automatic refund to source (kv_app unit of work; nothing granted to kv_relay)
    this.registry.register(this.orderCancelledRefund);
    // PC-56 TENANT-SW-b · F-11 — RETIRED: BookingClockedOutHandler (`labour.wages_paid` → promote `payouts` with reference_type
    // 'labour_booking') is no longer registered. Nothing ever wrote such a payout: labour wages are WALLET LEGS (escrow Hold → worker
    // Main), paid by the daily 18:00 IST wage run (modules/labour, wage-run.service). The class stays for its repository spec; the
    // HOTFIX-2 relay gate's case for it is removed with this line. (`this.bookingClockedOut` is kept injected only so the provider graph
    // is unchanged; nothing calls it.)
    void this.bookingClockedOut;
    // per-job env gate (SETTLEMENT_STATEMENTS_JOB_ENABLED), independent of the runner-wide JOBS_ENABLED kill-switch
    if (this.config.jobs.settlementStatements.enabled) this.jobRegistry.register(this.settlementStatementsCadenceJob);
    // S5 REVIEW P0: PAYOUT_EXECUTION_JOB_ENABLED (default true) — without this, POST /v1/payouts queues
    // a payout that never disburses (PayoutExecutionJob existed but was registered nowhere).
    if (this.config.jobs.payoutExecution.enabled) this.jobRegistry.register(this.payoutExecutionCadenceJob);
    // PC-56 FOLLOW-17b E-1: pending_approval → expired past the cut-off, claims released unpaid — every 15 min, OFF until `payout_batch_expiry` is ON
    this.jobRegistry.register(this.payoutBatchExpiryClock);
    // PC-56 FOLLOW-18 D-1: a never-sent payout leaves a signed batch 72 h past execute_at, unpaid — hourly, OFF until `payout_batch_stall_release` is ON
    this.jobRegistry.register(this.payoutBatchStallReleaseClock);
    // PC-56 FOLLOW-19 R-2: a payout processing > 30 min is looked up at the provider (read only) — every 15 min, OFF until `payout_reconciliation` is ON
    this.jobRegistry.register(this.payoutReconciliationClock);
  }
}
