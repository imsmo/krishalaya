// modules/communication/communication.module.ts
// Communication (PRD M13) — the NOTIFICATION SPINE. Krishalaya owns the policy + content: a GLOBAL event
// catalog, per event×channel×language templates (+ tenant overrides), user preferences + quiet hours, and the
// partitioned delivery log with cost tracking. Every module's domain events flow through the outbox relay; the
// DomainEventFanoutHandler (one per mapped event type) renders + dispatches notifications via the EXTERNAL
// notifier gateway (push/in-app/email/sms — resilience-wrapped, degrade-not-die) inside the relay tx. Gated by
// the `communication` flag (default OFF).
//
// SCOPE: (A) the NOTIFICATION SPINE — event catalog browse + tenant template authoring + preferences + quiet
// hours + inbox (list/mark-read) + delivery-status webhook + the domain-event→notification fanout with channel
// resolution (opt-out + quiet-hours + critical bypass) + external dispatch via the gateway port; AND (B) the
// MESSAGING vertical — conversations + messages (chat, partitioned) + masked privacy-proxy calls via the masking
// provider port. A new chat message emits comm.message_posted, which the SAME fanout turns into a push/in-app
// alert to the other participants. Gated by the `communication` flag (default OFF).
// DEFERRED: the smart-digest batching engine + a DB-level failed-notification retry poller; IVR/voice rendering.
// [PC-56 TENANT-8b] Built: suppressed/held rows written by the fan-out and released by `HeldReleaseCadenceJob`; the
// webhook's `failed`; the in-app-only inbox, the bell, the ladder, the member's own matrix (InboxService · PreferenceService).
// Still deferred and refused by name on the pages: the digest, collapse threads, archive, channel master switches.
// [PC-56 NOTIFY-1b] Built: one sender per channel (MSG91 transactional SMS, Amazon SES email) carried by `NotificationDispatchCadenceJob`
// OUTSIDE the relay transaction with the D-9 retry ladder (the retry poller W434 named); the daily SMS budget; the providers' receipts.
// [PC-56 TENANT-8e] The broadcast plane: drafts, the send / cancel acts, the registered schedule job, recipients keyed to the
// log, counts from the log, the `communication.broadcasts` export; WhatsApp declared by name (`WhatsAppService`, no provider).
import { Module, OnModuleInit, OnApplicationBootstrap, Inject, Logger } from '@nestjs/common';
import { OUTBOX_HANDLER_REGISTRY } from '../../core/outbox/event-envelope';
import { OutboxHandlerRegistry } from '../../core/outbox/outbox.dispatcher';
import { NotificationsController } from './controllers/v1/notifications.controller';
import { PreferencesController } from './controllers/v1/preferences.controller';
import { TemplatesController } from './controllers/v1/templates.controller';
import { DeliveryWebhookController } from './controllers/v1/delivery-webhook.controller';
import { ConversationsController } from './controllers/v1/conversations.controller';
import { MaskedCallsController } from './controllers/v1/masked-calls.controller';
import { MaskedCallWebhookController } from './controllers/v1/masked-call-webhook.controller';
import { DevicesController } from './controllers/v1/devices.controller';
import { BroadcastsController } from './controllers/v1/broadcasts.controller';
import { WhatsAppController } from './controllers/v1/whatsapp.controller';
import { WhatsAppService } from './services/whatsapp.service';
import { WhatsAppRepository } from './repositories/whatsapp.repository';
import { BroadcastScheduleCadenceJob } from './jobs/broadcast-schedule.cadence-job';
import { BroadcastsDataset } from './exports/broadcasts.dataset';
import { UiMessageRepository } from '../../core/i18n/ui-message.repository';
import { DATASET_REGISTRY, DatasetRegistry } from '../../core/exports-plane/dataset.registry';
import { OUTBOX_WRITER, OutboxWriter } from '../../core/outbox/outbox.writer';
import { AUDIT_WRITER, AuditWriter } from '../../core/audit/audit.writer';
import { NotificationService } from './services/notification.service';
import { BroadcastService } from './services/broadcast.service';
import { BroadcastRepository } from './repositories/broadcast.repository';
import { BroadcastRequestedHandler } from './events/handlers/broadcast-requested.handler';
// PC-56 STORE-4b · D2d: a dispute decision locks the trade's thread (kind `dispute`) on the relay transaction
import { DisputeResolvedLockHandler } from './events/handlers/dispute-resolved-lock.handler';
import { PreferenceService } from './services/preference.service';
import { InboxService } from './services/inbox.service';
import { HeldReleaseCadenceJob } from './jobs/held-release.cadence-job';
import { SCHEDULED_JOB_REGISTRY, ScheduledJobRegistry } from '../../core/jobs/scheduled-job.registry';
import { TemplateOverrideService } from './services/template-override.service';
import { ConversationService } from './services/conversation.service';
import { MessageService } from './services/message.service';
import { MaskedCallService } from './services/masked-call.service';
import { DeviceService } from './services/device.service';
import { NotificationEventRepository } from './repositories/notification-event.repository';
import { NotificationTemplateRepository } from './repositories/notification-template.repository';
import { NotificationPreferenceRepository } from './repositories/notification-preference.repository';
import { QuietHoursRepository } from './repositories/quiet-hours.repository';
import { NotificationRepository } from './repositories/notification.repository';
import { ConversationRepository } from './repositories/conversation.repository';
import { MessageRepository } from './repositories/message.repository';
import { MaskedCallRepository } from './repositories/masked-call.repository';
import { PushDeviceRepository } from './repositories/push-device.repository';
import { notificationGatewayProvider, maskingProviderProvider, pushSenderProvider } from './gateway/gateway.provider';
import { DomainEventFanoutHandler } from './events/handlers/domain-event-fanout.handler';
import { NOTIFICATION_EVENT_MAP } from './events/notification-event-map';
// PC-56 STORE-4c · B3 (founder D2): the fan-out and the preference matrix read the `marketing` consent THROUGH identity's ConsentService
// (exported by IdentityModule; identity does not import this module — no cycle).
import { IdentityModule } from '../identity/identity.module';
// PC-56 NOTIFY-1b · one sender per channel, the dispatch job, the real providers' receipts, the boot rules.
import { channelRouterProvider } from './gateway/gateway.provider';
import { CHANNEL_ROUTER, ChannelRouter } from './gateway/channel-router';
import { NotificationDispatchCadenceJob } from './jobs/notification-dispatch.cadence-job';
import { ProviderReceiptsController } from './controllers/v1/provider-receipts.controller';
import { SNS_CERT_FETCHER, fetchSnsCert } from './gateway/sns-signature';
import { notifyBootVerdict } from './domain/boot-rules';
import { AppConfig } from '../../core/config/app-config';
import { UNIT_OF_WORK, UnitOfWork } from '../../core/database/unit-of-work';
// PC-56 NOTIFY-1c · the one-click unsubscribe (D-11) and the tenant's own sender (D-12).
import { UnsubscribeController } from './controllers/v1/unsubscribe.controller';
import { TenantSendersController } from './controllers/v1/tenant-senders.controller';
import { UnsubscribeService } from './services/unsubscribe.service';
import { TenantSenderService } from './services/tenant-sender.service';
import { TenantSenderRepository } from './repositories/tenant-sender.repository';
import { notifyEmailLinksProvider, sesIdentityProvider } from './gateway/gateway.provider';

@Module({
  imports: [IdentityModule],
  controllers: [NotificationsController, PreferencesController, TemplatesController, DeliveryWebhookController, ConversationsController, MaskedCallsController, MaskedCallWebhookController, DevicesController, BroadcastsController, WhatsAppController, ProviderReceiptsController, UnsubscribeController, TenantSendersController],
  providers: [
    NotificationService, PreferenceService, InboxService, HeldReleaseCadenceJob, TemplateOverrideService, ConversationService, MessageService, MaskedCallService, DeviceService, BroadcastService,
    WhatsAppService, WhatsAppRepository, BroadcastScheduleCadenceJob, BroadcastsDataset, UiMessageRepository,
    NotificationEventRepository, NotificationTemplateRepository, NotificationPreferenceRepository, QuietHoursRepository, NotificationRepository,
    ConversationRepository, MessageRepository, MaskedCallRepository, PushDeviceRepository, BroadcastRepository,
    notificationGatewayProvider, maskingProviderProvider, pushSenderProvider,
    channelRouterProvider, NotificationDispatchCadenceJob, { provide: SNS_CERT_FETCHER, useValue: fetchSnsCert },
    UnsubscribeService, TenantSenderService, TenantSenderRepository, notifyEmailLinksProvider, sesIdentityProvider,
  ],
  exports: [NotificationService, ConversationService, MessageService, MaskedCallService],
})
export class CommunicationModule implements OnModuleInit, OnApplicationBootstrap {
  private readonly log = new Logger('CommunicationModule');
  constructor(
    @Inject(OUTBOX_HANDLER_REGISTRY) private readonly registry: OutboxHandlerRegistry,
    private readonly notifications: NotificationService,
    private readonly broadcasts: BroadcastRepository,
    @Inject(SCHEDULED_JOB_REGISTRY) private readonly jobs: ScheduledJobRegistry,
    private readonly heldRelease: HeldReleaseCadenceJob,
    private readonly broadcastSchedule: BroadcastScheduleCadenceJob,
    private readonly broadcastsDataset: BroadcastsDataset,
    @Inject(DATASET_REGISTRY) private readonly datasets: DatasetRegistry,
    @Inject(OUTBOX_WRITER) private readonly outbox: OutboxWriter,
    @Inject(AUDIT_WRITER) private readonly audit: AuditWriter,
    private readonly conversations: ConversationRepository,
    private readonly dispatch: NotificationDispatchCadenceJob,
    @Inject(CHANNEL_ROUTER) private readonly router: ChannelRouter,
    private readonly config: AppConfig,
    @Inject(UNIT_OF_WORK) private readonly uow: UnitOfWork,
  ) {}

  /** PC-56 NOTIFY-1b (E-9) · production refuses to start with serving templates no provider can carry (see domain/boot-rules.ts). */
  async onApplicationBootstrap(): Promise<void> {
    if (!this.config.isProd) return;
    const facts = await this.uow.run('', async (tx) => {
      const r = await tx.query<{ email: number; sms: number; price: unknown }>(
        `SELECT
           (SELECT count(*)::int FROM notification_templates t JOIN notification_template_versions v ON v.id = t.serving_version_id AND v.lifecycle = 'approved'
             WHERE t.tenant_id IS NULL AND t.is_active AND t.deleted_at IS NULL AND t.channel = 'email') AS email,
           (SELECT count(*)::int FROM notification_templates t JOIN notification_template_versions v ON v.id = t.serving_version_id AND v.lifecycle = 'approved'
              JOIN notification_events e ON e.code = t.event_code AND e.sms_budget_class = 'notice'
             WHERE t.tenant_id IS NULL AND t.is_active AND t.deleted_at IS NULL AND t.channel = 'sms') AS sms,
           kv_platform_setting('notify.sms_price_paise_per_segment') AS price`);
      return r.rows[0];
    });
    const price = facts?.price;
    const v = notifyBootVerdict({
      isProd: true, servingEmailTemplates: Number(facts?.email ?? 0), servingSmsNoticeTemplates: Number(facts?.sms ?? 0),
      hasEmailSender: this.router.hasRealSender('email'), hasSmsSender: this.router.hasRealSender('sms'),
      smsPriceSet: price !== null && price !== undefined && typeof price !== 'object' && Number.isFinite(Number(price)),
    });
    for (const w of v.warn) this.log.error(w);
    if (v.refuse.length > 0) throw new Error(`notifications refuse to start in production: ${v.refuse.join('; ')}`);
  }
  // Register one fanout consumer per mapped domain-event type (the registry keys by a single eventType).
  onModuleInit(): void {
    for (const entry of NOTIFICATION_EVENT_MAP) this.registry.register(new DomainEventFanoutHandler(entry, this.notifications));
    // The tenant-broadcast fan-out (communication.broadcast_requested → notification spine, batched).
    this.registry.register(new BroadcastRequestedHandler(this.broadcasts, this.notifications, this.outbox, this.audit));
    // PC-56 STORE-4b · D2d: `disputes.dispute_resolved` → every order / dispute thread of the trade locked `dispute` (idempotent; relay gate case).
    this.registry.register(new DisputeResolvedLockHandler(this.conversations, this.outbox, this.audit));
    // PC-56 TENANT-8e (F-21): `scheduled_at` is honoured — a due scheduled broadcast is queued by this REGISTERED job.
    this.jobs.register(this.broadcastSchedule);
    // PC-56 TENANT-8e · W2839/W2840: the broadcast history on the export plane. No WhatsApp dataset exists (the receipt says so).
    this.datasets.register(this.broadcastsDataset);
    // PC-56 TENANT-8b (F-4): the morning half of quiet hours. NOT behind an env gate — a hold nothing releases is the
    // silent drop F-4 names. Its emergency stop is the kill-switch flag `notification.held_release_kill_switch`, and the
    // runner-wide JOBS_ENABLED switch still applies.
    this.jobs.register(this.heldRelease);
    // PC-56 NOTIFY-1b (F-7): the real providers are called ONLY by this job, outside the relay transaction; it owns the ladder (D-9).
    this.jobs.register(this.dispatch);
  }
}
