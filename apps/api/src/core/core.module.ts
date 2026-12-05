// core/core.module.ts
// THE platform plumbing module. Global, imported once by AppModule. It binds
// every abstract infrastructure contract to its concrete implementation so that
// business modules depend only on tokens (UNIT_OF_WORK, OUTBOX_WRITER, …) and
// never on `pg`, Redis, etc. Swapping an implementation (e.g. OpenSearch search,
// Kafka outbox) is a one-line change here — no module rewrites.
import { Global, Inject, Module, OnModuleInit } from '@nestjs/common';
import { APP_FILTER, APP_INTERCEPTOR, APP_GUARD } from '@nestjs/core';
import Redis from 'ioredis';

import { ConfigModule } from './config/config.module';
import { DatabaseModule } from './database/database.module';
import { CacheModule } from './cache/cache.module';
import { SearchModule } from './search/search.module';
import { AuditModule } from './audit/audit.module';
import { FeatureFlagsModule } from './feature-flags/flags.module';
import { I18nModule } from './i18n/i18n.module';
import { RateLimitGuard } from './http/rate-limit.guard';

import { TokenService, TOKEN_SERVICE } from './auth/token.service';
import { OtpService, OTP_SERVICE, SMS_SENDER } from './auth/otp.service';
import { RefreshTokenService } from './auth/refresh-token.service';
import { smsSenderProvider } from './auth/sms-sender.provider';
import { SmsBudgetService, SMS_BUDGET } from './notify/sms-budget';
import { PlatformOpsNotices, OPS_NOTICES } from './notify/ops-notice';
import { RoleCacheService, ROLE_CACHE_SERVICE } from './rbac/role-cache.service';

import { OUTBOX_WRITER } from './outbox/outbox.writer';
import { PgOutboxWriter } from './outbox/outbox.writer.pg';
import { OutboxHandlerRegistry } from './outbox/outbox.dispatcher';
import { OUTBOX_HANDLER_REGISTRY } from './outbox/event-envelope';
import { OutboxRelayRunner } from './outbox/relay.runner';
import { ScheduledJobRegistry, SCHEDULED_JOB_REGISTRY } from './jobs/scheduled-job.registry';
import { ProposalApplierRegistry, PROPOSAL_APPLIER_REGISTRY } from './jobs/proposal-applier.registry';
import { ScheduledJobsRunner } from './jobs/jobs.runner';
import { QUOTA_SERVICE } from './quota/quota.service';
import { PgQuotaService } from './quota/quota.service.pg';
import { IDEMPOTENCY_SERVICE } from './idempotency/idempotency.service';
import { PgIdempotencyService } from './idempotency/idempotency.service.pg';
import { METRICS } from './observability/metrics';
import { ResilienceService, RESILIENCE } from './resilience/resilience.service';
import { CircuitEventRecorder } from './resilience/circuit-event.recorder';
import { INBOUND_WEBHOOK_SINK } from './webhooks/inbound-webhook.recorder';
import { RazorpayxEventRegistry, RAZORPAYX_EVENT_REGISTRY } from './webhooks/razorpayx-event.registry';
import { PgInboundWebhookSink } from './webhooks/inbound-webhook.sink.pg';
import { WALLET_SERVICE } from './wallet/wallet.port';
import { InProcessWalletClient } from './wallet/wallet.client.inprocess';
import { LedgerRepository } from './wallet/ledger.repository';
import { ReconciliationService } from './wallet/reconciliation.service';
import { PromMetrics } from './observability/metrics.prom';
import { AppConfig } from './config/app-config';
import { FlagsService } from './feature-flags/flags.service';
import { REALTIME_PUBLISHER, NoopRealtimePublisher } from './realtime/realtime-publisher';
import { RedisRealtimePublisher } from './realtime/realtime-publisher.redis';
import { RealtimeFanoutRegistrar } from './realtime/realtime.registrar';

import { AuthGuard } from './auth/auth.guard';
import { PermissionsGuard } from './auth/permissions.guard';
import { TenantResolver } from './tenancy-context/tenant-resolver';
import { TenantSlugResolver } from './tenancy-context/tenant-slug-resolver';
import { TenantContextMiddleware } from './tenancy-context/tenant-context.middleware';
// PC-56 ADMIN-9b: the honouring half of impersonation. admin-api has minted act-as tokens since 0038 and this realm
// had no verifier, so every W008 promise described behaviour that did not exist.
import { ImpersonationGate } from './auth/impersonation.gate';
import { ImpersonationReadOnlyGuard } from './auth/impersonation-read-only.guard';
import { AuditorReadOnlyGuard } from './auth/auditor-read-only.guard';
import { ImpersonationInterceptor } from './auth/impersonation.interceptor';
// PC-56 TENANT-SW-c: the per-tenant session cut-off (removed from the team) and the staff-2FA requirement, on every request.
import { SessionPostureGuard, SessionPostureService } from './auth/session-posture.guard';
import { RequestIdMiddleware } from './http/request-id.middleware';
import { SecurityHeadersMiddleware } from './http/security-headers.middleware';
import { HttpLogMiddleware } from './http/http-log.middleware';
import { ClientIpMiddleware } from './http/client-ip';   // PC-56 STORE-1a · A1
import { AllExceptionsFilter } from './http/exception.filter';
import { ResponseInterceptor } from './http/response.interceptor';
import { BackpressureInterceptor } from './backpressure/backpressure.interceptor';
import { CellGuard } from './cells/cell.guard';

import { HealthController } from './health/health.controller';
import { MetricsController } from './observability/metrics.controller';
import { StorefrontBrandingController } from './tenancy-context/storefront-branding.controller';
// PC-56 STORE-1b · B2/B3: the platform home's and tenant home's public reads, and the clock behind the precomputed public counts.
import { StorefrontPublicController } from './tenancy-context/storefront-public.controller';
import { StorefrontPublicReadModel } from './tenancy-context/storefront-public.read-model';
import { StorefrontPublicStatsJob, STOREFRONT_PUBLIC_STATS_MS } from './tenancy-context/storefront-public-stats.job';
import { PgPoolProvider } from './database/pg-pool.provider';

@Global()
@Module({
  imports: [ConfigModule, DatabaseModule, CacheModule, SearchModule, AuditModule, FeatureFlagsModule, I18nModule],
  controllers: [HealthController, MetricsController, StorefrontBrandingController, StorefrontPublicController],
  providers: [
    { provide: OUTBOX_WRITER, useClass: PgOutboxWriter },
    { provide: QUOTA_SERVICE, useClass: PgQuotaService },
    { provide: IDEMPOTENCY_SERVICE, useClass: PgIdempotencyService },
    PromMetrics,
    { provide: METRICS, useExisting: PromMetrics },
    ResilienceService, { provide: RESILIENCE, useExisting: ResilienceService },
    // PC-56 ADMIN-11c. The breaker transition sink and the inbound receipt sink. **BOTH ARE EXPORTED**, because the
    // ADMIN-10 lesson was a module that imported three services and listed none: it compiled clean and 500'd at the
    // first request.
    CircuitEventRecorder,
    { provide: INBOUND_WEBHOOK_SINK, useClass: PgInboundWebhookSink },
    LedgerRepository, InProcessWalletClient, { provide: WALLET_SERVICE, useExisting: InProcessWalletClient },
    ReconciliationService,
    OutboxHandlerRegistry, { provide: OUTBOX_HANDLER_REGISTRY, useExisting: OutboxHandlerRegistry },
    // KV-BL-063: drains OUTBOX_HANDLER_REGISTRY on an in-process timer (OnApplicationBootstrap, once
    // every module's onModuleInit has registered its handlers — RealtimeFanoutRegistrar just below,
    // OrdersModule, PaymentsModule, …). Own dedicated kv_relay pool; see relay.runner.ts.
    OutboxRelayRunner,
    // P0-9-follow-on: registry + runner for the pilot's CADENCE-driven domain-handler jobs (settlement
    // statement generation, …) — the time-based sibling of OutboxRelayRunner above. Modules register a
    // ScheduledJob into SCHEDULED_JOB_REGISTRY at their own onModuleInit (see payments.module.ts); the
    // runner starts OnApplicationBootstrap once every module has registered. Own dedicated kv_relay
    // pool; see core/jobs/jobs.runner.ts.
    ScheduledJobRegistry, { provide: SCHEDULED_JOB_REGISTRY, useExisting: ScheduledJobRegistry },
    // PC-56 KYC-1b: other modules' RazorpayX events on the ONE signed webhook path (identity's ₹1 bank check)
    RazorpayxEventRegistry, { provide: RAZORPAYX_EVENT_REGISTRY, useExisting: RazorpayxEventRegistry },
    // PC-56 TENANT-SW-a: modules register the appliers of their maker-checker proposals; 13b's apply job drives them.
    ProposalApplierRegistry, { provide: PROPOSAL_APPLIER_REGISTRY, useExisting: ProposalApplierRegistry },
    ScheduledJobsRunner,
    // realtime fan-out: bridge selected outbox events → Redis Pub/Sub for the realtime-gateway pods.
    // Redis-backed when REDIS_URL is set, else a no-op (Law 12: the platform runs fine without live fan-out).
    // Uses a DEDICATED pub connection (pub/sub must not share the cache client). Gated by `realtime_fanout`.
    {
      provide: REALTIME_PUBLISHER,
      useFactory: (config: AppConfig, resilience: ResilienceService) => {
        const url = config.redis.url;
        if (!url) return new NoopRealtimePublisher();
        return new RedisRealtimePublisher(new Redis(url, { maxRetriesPerRequest: 2, lazyConnect: false }), resilience);
      },
      inject: [AppConfig, ResilienceService],
    },
    RealtimeFanoutRegistrar,
    AuthGuard, PermissionsGuard,
    ImpersonationGate, ImpersonationReadOnlyGuard, ImpersonationInterceptor,
    TenantResolver, TenantSlugResolver, TenantContextMiddleware, RequestIdMiddleware, SecurityHeadersMiddleware,
    HttpLogMiddleware, ClientIpMiddleware,
    StorefrontPublicReadModel,
    { provide: StorefrontPublicStatsJob, useFactory: (pools: PgPoolProvider) => new StorefrontPublicStatsJob(STOREFRONT_PUBLIC_STATS_MS, pools), inject: [PgPoolProvider] },
    // auth + RBAC platform services (used by the identity module's auth flow)
    TokenService, { provide: TOKEN_SERVICE, useExisting: TokenService },
    OtpService, { provide: OTP_SERVICE, useExisting: OtpService },
    RefreshTokenService,
    RoleCacheService, { provide: ROLE_CACHE_SERVICE, useExisting: RoleCacheService },
    // SMS provider chosen by config: msg91 (Indian DLT) / twilio (global) / noop (dev) — factory extracted to
    // sms-sender.provider.ts [DEV-31] so the config-driven driver selection is independently unit-testable.
    smsSenderProvider,
    // PC-56 NOTIFY-1b (founder D-7/D-8): the platform's daily SMS budget — every SMS sender asks it first (codes are exempt, metered).
    SmsBudgetService, { provide: SMS_BUDGET, useExisting: SmsBudgetService },
    PlatformOpsNotices, { provide: OPS_NOTICES, useExisting: PlatformOpsNotices },
    // global error envelope + success envelope
    { provide: APP_FILTER, useClass: AllExceptionsFilter },
    { provide: APP_GUARD, useClass: CellGuard }, // PC-53: residency guard — strict no-op until a second cell exists
    { provide: APP_INTERCEPTOR, useClass: BackpressureInterceptor }, // PC-51: FIRST — shed cheaply before any work
    { provide: APP_INTERCEPTOR, useClass: ResponseInterceptor },
    { provide: APP_GUARD, useClass: RateLimitGuard },  // global edge rate limit (per-route @RateLimit overrides)
    // PC-56 ADMIN-9b. GLOBAL, not a decorator: a read-only rule that has to be remembered on each new route is a rule
    // that will be forgotten on one. The guard refuses a mutating method under an act-as token; the interceptor checks
    // the grant is still live and writes the per-request record W008 promises.
    { provide: APP_GUARD, useClass: ImpersonationReadOnlyGuard },
    // PC-56 TENANT-9c. GLOBAL for the same reason: an auditor session is refused every non-GET on every route, and the
    // three carve-outs are named on their routes (`@AuditorReadAct`) and enumerated by a spec over the real router.
    { provide: APP_GUARD, useClass: AuditorReadOnlyGuard },
    { provide: APP_INTERCEPTOR, useClass: ImpersonationInterceptor },
    // PC-56 TENANT-SW-c. GLOBAL: a removed staff member's old access token (SESSION_REVOKED) and a staff session without the 2FA
    // its organisation requires (TWO_FACTOR_REQUIRED) are refused on every route; the exemptions are named on their routes.
    SessionPostureService,
    { provide: APP_GUARD, useClass: SessionPostureGuard },
  ],
  exports: [
    OUTBOX_WRITER, QUOTA_SERVICE, IDEMPOTENCY_SERVICE, METRICS, PromMetrics,
    ImpersonationGate,
    ResilienceService, RESILIENCE, CircuitEventRecorder, INBOUND_WEBHOOK_SINK,
    WALLET_SERVICE, InProcessWalletClient, LedgerRepository, ReconciliationService,
    OutboxHandlerRegistry, OUTBOX_HANDLER_REGISTRY,
    ScheduledJobRegistry, SCHEDULED_JOB_REGISTRY, ProposalApplierRegistry, PROPOSAL_APPLIER_REGISTRY,
    RazorpayxEventRegistry, RAZORPAYX_EVENT_REGISTRY,
    AuthGuard, PermissionsGuard,
    ImpersonationGate, ImpersonationReadOnlyGuard, ImpersonationInterceptor, TenantResolver, TenantSlugResolver, TenantContextMiddleware, RequestIdMiddleware, SecurityHeadersMiddleware,
    HttpLogMiddleware, ClientIpMiddleware,
    TokenService, TOKEN_SERVICE, OtpService, OTP_SERVICE, RefreshTokenService,
    RoleCacheService, ROLE_CACHE_SERVICE, SMS_SENDER, SmsBudgetService, SMS_BUDGET, PlatformOpsNotices, OPS_NOTICES,
    SessionPostureService,
    ConfigModule, DatabaseModule, CacheModule, SearchModule, AuditModule, FeatureFlagsModule, I18nModule,
  ],
})
export class CoreModule implements OnModuleInit {
  constructor(
    private readonly resilience: ResilienceService,
    private readonly circuitEvents: CircuitEventRecorder,
    @Inject(SCHEDULED_JOB_REGISTRY) private readonly jobs: ScheduledJobRegistry,
    private readonly publicStats: StorefrontPublicStatsJob,
  ) {}

  /**
   * PC-56 ADMIN-11c: install the breaker transition sink BEFORE anything can make an outbound call.
   *
   * **THE ORDER MATTERS AND IS EASY TO GET WRONG.** `ResilienceService` creates a breaker lazily, on the first call to a
   * dependency, and hands it whatever observer is installed AT THAT MOMENT. Installing the sink later than the first
   * outbound call would leave that dependency's breaker permanently silent — visible to nobody, and looking exactly
   * like a dependency that never fails. `onModuleInit` runs before the HTTP server accepts a request, which is the
   * only point where "before any call" is guaranteed.
   */
  onModuleInit(): void {
    this.resilience.useCircuitObserver(this.circuitEvents);
    // PC-56 STORE-1b · B3 (founder D3): "Today at a glance" is precomputed every 15 min — never counted on a request.
    this.jobs.register(this.publicStats);
  }
}
