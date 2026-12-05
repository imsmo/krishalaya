// modules/communication/__tests__/notify1b-senders.integration.spec.ts · PC-56 NOTIFY-1b · THE REAL SENDERS, live.
//
// Real PG16 (the harness's fresh database), the fan-out as kv_app under RLS, the dispatch job on a pool that LOGS IN as kv_relay, and the
// providers as STUBS ON 127.0.0.1 — MSG91's flow / OTP API and Amazon SES v2 (the real AWS SDK, pointed at the stub). No real network.
//   I1  payment.success end to end: SMS under its DLT template id with the variables by name (never the body), email from "<Tenant> via
//       Krishalaya" through the configuration set; an UNVERIFIED address is `failed · unverified_address`;
//   I2  the ladder (D-9): 5xx → retry at +1 m → `sent` on attempt 2; 4xx → `failed` final, never retried; six transient failures → final +
//       ONE ops notice;
//   I3  a provider that hangs 10 s never holds the fan-out (the relay transaction) and never holds the row's lock while in flight;
//   I4  a routine email primary whose receipt says FAILED takes EXACTLY ONE SMS fallback; a replayed receipt adds none;
//   I5  the day's SMS budget exhausted: a notice is `suppressed · budget`, the delivery CODE still goes; the 100 % notice is raised once;
//   I6  an SES bounce through a SIGNED SNS message suppresses the address and the next email to it; a bad signature is refused;
//   I7  the staff invite SMS goes out under MSG91 on its own DLT template, variables by name.
import { randomUUID, generateKeyPairSync, createSign } from 'node:crypto';
import { createServer, IncomingMessage, Server, ServerResponse } from 'node:http';
import { AddressInfo } from 'node:net';
import { Pool } from 'pg';
import { makeTenant, makeUser } from '../../../../test/helpers/fixtures';
import { allowDeliveryChannels } from '../../../../test/helpers/delivery-channels';
import { AppConfig } from '../../../core/config/app-config';
import { PgPoolProvider } from '../../../core/database/pg-pool.provider';
import { ShardRouter } from '../../../core/sharding/shard-router';
import { PgUnitOfWork } from '../../../core/database/unit-of-work.pg';
import { PgReadReplicaProvider } from '../../../core/database/read-replica.pg';
import { PgOutboxWriter } from '../../../core/outbox/outbox.writer.pg';
import { PromMetrics } from '../../../core/observability/metrics.prom';
import { FlagsService } from '../../../core/feature-flags/flags.service';
import { InMemoryCacheService } from '../../../core/cache/cache.service.in-memory';
import { ResilienceService } from '../../../core/resilience/resilience.service';
import { SmsBudgetService, derivedRef, budgetDayOf } from '../../../core/notify/sms-budget';
import { PlatformOpsNotices } from '../../../core/notify/ops-notice';
import { Msg91SmsSender } from '../../../core/auth/sms.msg91';
import { resolveKek, sealEnvelope } from '../../../core/secrets/secret-envelope';
import { UiMessageRepository } from '../../../core/i18n/ui-message.repository';
import { NoopNotificationGateway } from '../gateway/noop.gateway';
import { PushSender } from '../gateway/push-sender.port';
import { buildChannelRouter } from '../gateway/gateway.provider';
import { canonicalString, SnsMessage } from '../gateway/sns-signature';
import { PushDeviceRepository } from '../repositories/push-device.repository';
import { NotificationEventRepository } from '../repositories/notification-event.repository';
import { NotificationTemplateRepository } from '../repositories/notification-template.repository';
import { NotificationPreferenceRepository } from '../repositories/notification-preference.repository';
import { QuietHoursRepository } from '../repositories/quiet-hours.repository';
import { NotificationRepository } from '../repositories/notification.repository';
import { NotificationService, ROUTINE_FANOUT_FLAG } from '../services/notification.service';
import { NotificationDispatchCadenceJob } from '../jobs/notification-dispatch.cadence-job';
import { ProviderReceiptsController } from '../controllers/v1/provider-receipts.controller';
import { StaffInvitedHandler } from '../../identity/events/handlers/staff-invited.handler';
import { VerificationTeamRepository } from '../../identity/repositories/verification-team.repository';

const APP_URL = process.env.DATABASE_URL;
const ADMIN_URL = process.env.DATABASE_ADMIN_URL;
const run = APP_URL && ADMIN_URL ? describe : describe.skip;

/* ---------------------------------------------------------------------------------------------------------- */
/* THE STUB PROVIDERS (127.0.0.1 only)                                                                         */
/* ---------------------------------------------------------------------------------------------------------- */
type Reply = { status: number; body: unknown; headers?: Record<string, string> } | 'hang';
interface Seen { path: string; headers: IncomingMessage['headers']; body: any }
class Stub {
  server!: Server; url = '';
  seen: Seen[] = [];
  /** scripted replies per path, consumed in order; when empty the default (success) answers */
  plan = new Map<string, Reply[]>();
  private n = 0;
  async start(): Promise<void> {
    this.server = createServer((req, res) => this.handle(req, res));
    await new Promise<void>((r) => this.server.listen(0, '127.0.0.1', () => r()));
    this.url = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }
  async stop(): Promise<void> { this.server.closeAllConnections?.(); await new Promise<void>((r) => this.server.close(() => r())); }
  of(path: string): Seen[] { return this.seen.filter((s) => s.path === path); }
  private handle(req: IncomingMessage, res: ServerResponse) {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      const path = (req.url ?? '').split('?')[0];
      let body: unknown = raw; try { body = JSON.parse(raw); } catch { /* keep text */ }
      this.seen.push({ path, headers: req.headers, body });
      const queued = this.plan.get(path)?.shift();
      if (queued === 'hang') return;   // never answers (the client's timeout decides)
      const reply = queued ?? this.defaultFor(path);
      res.writeHead(reply.status, { 'content-type': 'application/json', ...(reply.headers ?? {}) });
      res.end(JSON.stringify(reply.body));
    });
  }
  private defaultFor(path: string): Exclude<Reply, 'hang'> {
    this.n += 1;
    if (path === '/api/v5/flow') return { status: 200, body: { type: 'success', request_id: `msg91-req-${this.n}-${randomUUID().slice(0, 8)}` } };
    if (path === '/api/v5/otp') return { status: 200, body: { type: 'success', request_id: `msg91-otp-${this.n}` } };
    if (path === '/v2/email/outbound-emails') return { status: 200, body: { MessageId: `ses-${this.n}-${randomUUID().slice(0, 8)}` } };
    return { status: 404, body: {} };
  }
}

class NoPush implements PushSender { readonly providerCode = 'none'; async send() { return { sent: 0, invalidTokens: [] }; } }

const NOON_IST = new Date('2026-12-05T06:30:00Z');   // 12:00 IST — outside every quiet window
const TOPIC = 'arn:aws:sns:ap-south-1:000000000000:kv-ses-events-itest';
const CERT_URL = 'https://sns.ap-south-1.amazonaws.com/SimpleNotificationService-itest.pem';
const ROUTINE_EVENT = 'itest.notify1b_routine';
const FLOW = '/api/v5/flow'; const SES = '/v2/email/outbound-emails'; const OTP = '/api/v5/otp';

run('NOTIFY-1b · the real senders (integration: real Postgres + RLS, dispatch as kv_relay, providers stubbed on 127.0.0.1)', () => {
  const stub = new Stub();
  let admin: Pool; let relay: Pool; let pools: PgPoolProvider; let uow: PgUnitOfWork;
  let spine: NotificationService; let job: NotificationDispatchCadenceJob; let config: AppConfig; let repo: NotificationRepository;
  let budget: SmsBudgetService; let receipts: ProviderReceiptsController; let replica: PgReadReplicaProvider; let resilience: ResilienceService;
  let clock = NOON_IST;
  const tenant = randomUUID();
  const verified = randomUUID(); const unverified = randomUUID(); const routineUser = randomUUID(); const bouncer = randomUUID();
  const emailOf = (u: string) => `member-${u.slice(0, 8)}@example.invalid`;
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const PEM = publicKey.export({ type: 'spki', format: 'pem' }).toString();
  const restore: Array<() => Promise<void>> = [];

  const fan = (eventCode: string, recipients: string[], payload: Record<string, unknown> = {}) =>
    uow.run(tenant, (tx) => spine.fanout(tx, { tenantId: tenant, eventCode, recipients, payload, dedupeKey: `evt-${randomUUID()}` }));
  const rowsOf = async (u: string, event: string) => (await admin.query(
    `SELECT id, channel, status::text AS status, suppressed_reason, failure_reason, provider_msg_ref, attempts, next_attempt_at, fanout_key, created_at
       FROM notifications WHERE user_id = $1 AND event_code = $2 ORDER BY created_at, channel`, [u, event])).rows;
  const row = async (u: string, event: string, channel: string) => (await rowsOf(u, event)).filter((r: any) => r.channel === channel);
  const at = (ms: number) => new Date(NOON_IST.getTime() + ms);
  /** Register a DLT template id the way an operator would: a NEW approved version of the same words carrying the id, now serving. */
  async function registerDlt(event: string, lang: string, ref: string): Promise<void> {
    const t = (await admin.query(`SELECT id, serving_version_id FROM notification_templates WHERE tenant_id IS NULL AND event_code = $1 AND channel = 'sms' AND language_code = $2 AND deleted_at IS NULL`, [event, lang])).rows[0];
    const v = (await admin.query(
      `INSERT INTO notification_template_versions (template_id, tenant_id, event_code, channel, language_code, version_no, subject, body, provider_template_ref, body_sha256, lifecycle, needs_second_person, approved_at, reason)
       SELECT v.template_id, NULL, v.event_code, v.channel, v.language_code,
              (SELECT max(version_no) + 1 FROM notification_template_versions WHERE template_id = v.template_id), v.subject, v.body, $2, v.body_sha256, 'approved', v.needs_second_person, now(),
              'itest: the DLT id recorded'
         FROM notification_template_versions v WHERE v.id = $1 RETURNING id`, [t.serving_version_id, ref])).rows[0];
    await admin.query(`UPDATE notification_templates SET serving_version_id = $2 WHERE id = $1`, [t.id, v.id]);
    restore.push(async () => { await admin.query(`UPDATE notification_templates SET serving_version_id = $2 WHERE id = $1`, [t.id, t.serving_version_id]); });
  }
  async function setPlatformDefault(key: string, value: unknown): Promise<void> {
    const before = (await admin.query(`SELECT default_value FROM setting_definitions WHERE key = $1`, [key])).rows[0].default_value;
    await admin.query(`UPDATE setting_definitions SET default_value = $2::jsonb WHERE key = $1`, [key, JSON.stringify(value)]);
    restore.push(async () => { await admin.query(`UPDATE setting_definitions SET default_value = $2::jsonb WHERE key = $1`, [key, JSON.stringify(before)]); });
  }
  function signedSns(message: Record<string, unknown>, opts: { tamper?: boolean } = {}): string {
    const m = { Type: 'Notification', MessageId: randomUUID(), TopicArn: TOPIC, Message: JSON.stringify(message), Timestamp: new Date().toISOString(),
      SignatureVersion: '2', SigningCertURL: CERT_URL } as Omit<SnsMessage, 'Signature'>;
    const s = createSign('RSA-SHA256'); s.update(canonicalString(m as SnsMessage));
    const signed = { ...m, Signature: s.sign(privateKey, 'base64') };
    if (opts.tamper) signed.Message = JSON.stringify({ ...message, tampered: true });
    return JSON.stringify(signed);
  }
  const post = (body: unknown, headers: Record<string, string> = {}) => ({ body, headers, ip: '127.0.0.1' }) as never;

  beforeAll(async () => {
    await stub.start();
    admin = new Pool({ connectionString: ADMIN_URL });
    // the dispatch job's pool LOGS IN as kv_relay (production's shape; locally the role's password is 'dev', as the relay gate sets it)
    let relayUrl = process.env.RELAY_TEST_DATABASE_URL;
    if (!relayUrl) {
      await admin.query(`ALTER ROLE kv_relay WITH LOGIN PASSWORD 'dev'`);
      const u = new URL(APP_URL as string); u.username = 'kv_relay'; u.password = 'dev'; relayUrl = u.toString();
    }
    relay = new Pool({ connectionString: relayUrl, max: 4, application_name: 'notify1b-dispatch' });
    expect((await relay.query(`SELECT current_user AS u`)).rows[0].u).toBe('kv_relay');

    await makeTenant(admin, tenant, 'Sabar Dairy');
    restore.push(await allowDeliveryChannels(admin, [tenant], ['notify_sms', 'notify_email']));
    // the routine rule ON for this tenant only (Q24), allow-listed like the delivery switches
    const rf = (await admin.query(`SELECT is_enabled, rollout_pct, rules FROM feature_flags WHERE key = $1`, [ROUTINE_FANOUT_FLAG])).rows[0];
    await admin.query(`INSERT INTO feature_flags (key, description, is_enabled, rollout_pct, rules) VALUES ($1, 'test allow-list', true, 0, $2::jsonb)
                       ON CONFLICT (key) DO UPDATE SET is_enabled = true, rollout_pct = 0, rules = EXCLUDED.rules`, [ROUTINE_FANOUT_FLAG, JSON.stringify({ tenant_ids: [tenant] })]);
    restore.push(async () => {
      if (rf) await admin.query(`UPDATE feature_flags SET is_enabled = $2, rollout_pct = $3, rules = $4::jsonb WHERE key = $1`, [ROUTINE_FANOUT_FLAG, rf.is_enabled, rf.rollout_pct, JSON.stringify(rf.rules ?? {})]);
      else await admin.query(`DELETE FROM feature_flags WHERE key = $1`, [ROUTINE_FANOUT_FLAG]);
    });
    for (const u of [verified, unverified, routineUser, bouncer]) {
      await makeUser(admin, u);
      await admin.query(`UPDATE users SET language_code = 'en', email = $2, email_verified_at = CASE WHEN $3 THEN now() END WHERE id = $1`, [u, emailOf(u), u !== unverified]);
    }
    // the SMS price (D-7 — NULL ships; set here, as the founder will)
    await setPlatformDefault('notify.sms_price_paise_per_segment', 25);
    await registerDlt('payment.success', 'en', 'DLT-PAYMENT-SUCCESS-EN');
    await registerDlt('payout.credited', 'en', 'DLT-PAYOUT-CREDITED-EN');
    // a ROUTINE event whose primary is email (informational; in-app passive; SMS the fallback) — the fixture for I4
    await admin.query(`INSERT INTO notification_events (code, default_name, priority, default_channels, user_can_opt_out, batchable)
                       VALUES ($1, 'itest routine notice', 'informational', '["inapp","email","sms"]'::jsonb, true, false) ON CONFLICT (code) DO NOTHING`, [ROUTINE_EVENT]);
    for (const [channel, subject, ref] of [['email', 'Your notice', null], ['sms', null, 'DLT-ITEST-ROUTINE'], ['inapp', null, null]] as const) {
      const t = (await admin.query(`INSERT INTO notification_templates (event_code, channel, language_code, tenant_id, subject, body, provider_template_ref, is_active, lifecycle_status)
                                    VALUES ($1, $2, 'en', NULL, $3, 'A routine notice for you.', $4, true, 'approved') RETURNING id`, [ROUTINE_EVENT, channel, subject, ref])).rows[0];
      const v = (await admin.query(`INSERT INTO notification_template_versions (template_id, tenant_id, event_code, channel, language_code, version_no, subject, body, provider_template_ref, body_sha256, lifecycle, needs_second_person, approved_at, reason)
                                    VALUES ($1, NULL, $2, $3, 'en', 1, $4, 'A routine notice for you.', $5, encode(sha256(convert_to('A routine notice for you.', 'UTF8')), 'hex'), 'approved', false, now(), 'itest')
                                    RETURNING id`, [t.id, ROUTINE_EVENT, channel, subject, ref])).rows[0];
      await admin.query(`UPDATE notification_templates SET serving_version_id = $2 WHERE id = $1`, [t.id, v.id]);
    }

    config = new AppConfig({
      NODE_ENV: 'test', DATABASE_URL: APP_URL, JWT_ACCESS_SECRET: 'itest-secret-itest-secret', AUTH_HASH_PEPPER: 'itest-pepper-itest-pepper-32x!!', SHARD_COUNT: '1',
      SMS_PROVIDER: 'msg91', MSG91_AUTH_KEY: 'itest-msg91-key', MSG91_SENDER_ID: 'KRSHLY', MSG91_OTP_TEMPLATE_ID: 'DLT-OTP-LOGIN', MSG91_BASE_URL: stub.url,
      MSG91_TEMPLATE_ID_PARCEL_DELIVERY: 'DLT-DELIVERY-CODE', MSG91_TEMPLATE_ID_STAFF_INVITE_LINK: 'DLT-STAFF-INVITE-LINK', MSG91_TEMPLATE_ID_STAFF_INVITE_CODE: 'DLT-STAFF-INVITE-CODE',
      MSG91_DLR_WEBHOOK_SECRET: 'itest-dlr-secret-0123456789abcdef0123',
      EMAIL_PROVIDER: 'ses', SES_REGION: 'ap-south-1', SES_FROM_ADDRESS: 'notify@mail.example.invalid', SES_CONFIGURATION_SET: 'kv-notify-itest',
      SES_EVENTS_TOPIC_ARN: TOPIC, SES_ENDPOINT: stub.url, SES_ACCESS_KEY_ID: 'itest-access-key', SES_SECRET_ACCESS_KEY: 'itest-secret-key',
    });
    pools = new PgPoolProvider(config);
    const shards = new ShardRouter(config);
    uow = new PgUnitOfWork(pools, shards);
    replica = new PgReadReplicaProvider(pools, shards);
    const metrics = new PromMetrics();
    resilience = new ResilienceService(metrics);
    repo = new NotificationRepository(replica as any);
    budget = new SmsBudgetService(uow, metrics, () => clock);   // FOLLOW-6: the spec's clock, so the budget day is NOON_IST's (2026-12-05), not the wall day the run happens on
    spine = new NotificationService(uow, new PgOutboxWriter(), metrics, new NoopNotificationGateway(config), new NoPush(), new PushDeviceRepository(replica as any),
      new NotificationEventRepository(replica as any), new NotificationTemplateRepository(replica as any), new NotificationPreferenceRepository(replica as any),
      new QuietHoursRepository(replica as any), repo, new FlagsService(pools, new InMemoryCacheService()), () => clock, undefined,
      buildChannelRouter(config, resilience), budget, new PlatformOpsNotices(uow));
    job = new NotificationDispatchCadenceJob(metrics, spine, repo);
    const sink = { record: async () => ({ id: randomUUID(), createdAt: new Date().toISOString() }), settle: async () => undefined } as never;
    receipts = new ProviderReceiptsController(spine, config, sink, async (url) => { expect(url).toBe(CERT_URL); return PEM; });
  }, 60_000);

  // each case starts from a clean stub script and closed breakers (a case that opens one — I2c, by design — must not leak into the next)
  beforeEach(() => {
    stub.plan.clear();
    const b = (resilience as unknown as { breakers?: Map<string, unknown> })?.breakers;
    b?.delete('notify-msg91'); b?.delete('notify-ses');
  });

  afterAll(async () => {
    for (const r of restore.reverse()) await r().catch(() => undefined);
    await admin?.query(`DELETE FROM sms_spend_daily WHERE day = $1::date`, [budgetDayOf(NOON_IST, 'Asia/Kolkata')]).catch(() => undefined);
    await stub.stop(); await pools?.onModuleDestroy(); await relay?.end(); await admin?.end();
  });

  /* ======================================================================================================== */
  it('I1 · payment.success: the fan-out only QUEUES; the dispatch job (kv_relay) sends SMS under the DLT id with no body and email from "<Tenant> via Krishalaya"', async () => {
    clock = NOON_IST;
    const t0 = stub.seen.length;
    await fan('payment.success', [verified, unverified]);
    expect(stub.seen.length).toBe(t0);                                       // nothing left the process inside the fan-out
    const queued = await rowsOf(verified, 'payment.success');
    expect(queued.filter((r: any) => ['sms', 'email'].includes(r.channel)).map((r: any) => [r.channel, r.status, r.attempts, r.next_attempt_at !== null]))
      .toEqual([['email', 'queued', 0, true], ['sms', 'queued', 0, true]]);
    // D-3: the unverified address is never mailed — refused at the fan-out, by name
    expect((await row(unverified, 'payment.success', 'email')).map((r: any) => [r.status, r.failure_reason])).toEqual([['failed', 'unverified_address']]);

    const tally = await job.tick(relay, clock);
    expect(tally.errors).toBe(0);
    const sms = (await row(verified, 'payment.success', 'sms'))[0]; const email = (await row(verified, 'payment.success', 'email'))[0];
    expect([sms.status, sms.attempts, sms.next_attempt_at]).toEqual(['sent', 1, null]);
    expect([email.status, email.attempts, email.next_attempt_at]).toEqual(['sent', 1, null]);
    const flow = stub.of(FLOW).find((s) => s.body.template_id === 'DLT-PAYMENT-SUCCESS-EN')!;
    expect(flow.headers.authkey).toBe('itest-msg91-key');
    expect(flow.body).toMatchObject({ template_id: 'DLT-PAYMENT-SUCCESS-EN', sender: 'KRSHLY', recipients: [{ mobiles: expect.stringMatching(/^9198\d{8}$/) }] });
    expect(JSON.stringify(flow.body)).not.toMatch(/"(body|message|text)"/);   // the DLT id + variables, NEVER the words
    expect(sms.provider_msg_ref).toMatch(/^msg91-req-/);
    const mail = stub.of(SES).find((s) => s.body?.Destination?.ToAddresses?.[0] === emailOf(verified))!;
    expect(mail.body.FromEmailAddress).toBe('"Sabar Dairy via Krishalaya" <notify@mail.example.invalid>');
    expect(mail.body.ConfigurationSetName).toBe('kv-notify-itest');
    expect(mail.body.Content.Simple.Subject.Data.length).toBeGreaterThan(0);
    expect(email.provider_msg_ref).toMatch(/^ses-/);
    expect(stub.of(SES).some((s) => s.body?.Destination?.ToAddresses?.[0] === emailOf(unverified))).toBe(false);
  });

  it('I1b · payout.credited: the SMS variables go BY NAME in the order the words declare them', async () => {
    clock = NOON_IST;
    await fan('payout.credited', [verified], { amount: '500', last4: '4321' });
    await job.tick(relay, clock);
    const flow = stub.of(FLOW).find((s) => s.body.template_id === 'DLT-PAYOUT-CREDITED-EN')!;
    const recipient = flow.body.recipients[0];
    const body = (await admin.query(`SELECT v.body FROM notification_templates t JOIN notification_template_versions v ON v.id = t.serving_version_id
                                      WHERE t.tenant_id IS NULL AND t.event_code = 'payout.credited' AND t.channel = 'sms' AND t.language_code = 'en'`)).rows[0].body as string;
    const declared = [...new Set([...body.matchAll(/\{\{\s*(\w+)\s*\}\}/g)].map((m) => m[1]))];
    expect(Object.keys(recipient).filter((k) => k !== 'mobiles')).toEqual(declared);
    for (const k of declared) expect(recipient[k]).toBe(k === 'amount' ? '500' : '4321');
  });

  /* ======================================================================================================== */
  it('I2a · a 5xx is TRANSIENT: failed at attempt 1 with the next send at +1 m; at +1 m it is SENT on attempt 2', async () => {
    clock = NOON_IST;
    await fan('payment.success', [routineUser]);
    stub.plan.set(FLOW, [{ status: 503, body: { type: 'error', message: 'down' } }]);
    await job.tick(relay, clock);
    let sms = (await row(routineUser, 'payment.success', 'sms'))[0];
    expect([sms.status, sms.failure_reason, sms.attempts]).toEqual(['failed', 'notifier_unavailable', 1]);
    expect(new Date(sms.next_attempt_at).getTime()).toBe(NOON_IST.getTime() + 60_000);
    await job.tick(relay, at(59_000));                                       // not yet due
    expect((await row(routineUser, 'payment.success', 'sms'))[0].attempts).toBe(1);
    clock = at(61_000);
    await job.tick(relay, clock);
    sms = (await row(routineUser, 'payment.success', 'sms'))[0];
    expect([sms.status, sms.attempts, sms.next_attempt_at, sms.failure_reason]).toEqual(['sent', 2, null, null]);
  });

  it('I2b · a 4xx is DEFINITIVE: failed final at attempt 1, never retried', async () => {
    clock = NOON_IST;
    await fan('payment.success', [bouncer]);
    stub.plan.set(FLOW, [{ status: 400, body: { type: 'error', message: 'Template not approved' } }]);
    await job.tick(relay, clock);
    const sms = (await row(bouncer, 'payment.success', 'sms'))[0];
    expect([sms.status, sms.failure_reason, sms.attempts, sms.next_attempt_at]).toEqual(['failed', 'provider_rejected', 1, null]);
    const before = stub.of(FLOW).length;
    await job.tick(relay, at(13 * 3_600_000));
    expect(stub.of(FLOW).length).toBe(before);
    expect((await row(bouncer, 'payment.success', 'sms'))[0].attempts).toBe(1);
  });

  it('I2c · six transient failures (1 m · 5 m · 30 m · 2 h · 12 h) → failed FINAL and exactly ONE ops notice', async () => {
    clock = NOON_IST;
    const u = randomUUID(); await makeUser(admin, u);
    await admin.query(`UPDATE users SET language_code = 'en' WHERE id = $1`, [u]);
    await fan('payment.success', [u]);
    stub.plan.set(FLOW, Array.from({ length: 6 }, () => ({ status: 502, body: {} })));
    const ladder = [0, 60_000, 300_000, 1_800_000, 7_200_000, 43_200_000];
    let t = NOON_IST.getTime();
    for (let i = 0; i < ladder.length; i += 1) {
      t += ladder[i] + (i === 0 ? 0 : 1_000);
      clock = new Date(t);
      await job.tick(relay, clock);
      const r = (await row(u, 'payment.success', 'sms'))[0];
      expect(r.attempts).toBe(i + 1);
    }
    const final = (await row(u, 'payment.success', 'sms'))[0];
    expect([final.status, final.failure_reason, final.attempts, final.next_attempt_at]).toEqual(['failed', 'notifier_unavailable', 6, null]);
    const notices = (await admin.query(`SELECT tenant_id, summary FROM platform_ops_notices WHERE kind = 'notification_failed_final' AND ref_id = $1`,
      [derivedRef(`notification_failed_final:${final.id}`)])).rows;
    expect(notices).toHaveLength(1);
    expect(notices[0].tenant_id).toBeNull();
    expect(notices[0].summary).toEqual({ eventCode: 'payment.success', channel: 'sms', attempts: 6, reason: 'notifier_unavailable' });
    await job.tick(relay, new Date(t + 86_400_000));                          // nothing more, ever
    expect((await row(u, 'payment.success', 'sms'))[0].attempts).toBe(6);
    // (five straight failures opened the notice sender's breaker — Law 12, as designed; the 6th attempt failed fast on it. beforeEach closes it.)
    expect(resilience.stateOf('notify-msg91')).toBe('open');
  });

  /* ======================================================================================================== */
  it('I3 · a provider that HANGS 10 s never holds the fan-out, and the row is not locked while the send is in flight', async () => {
    clock = NOON_IST;
    const u = randomUUID(); await makeUser(admin, u);
    await admin.query(`UPDATE users SET language_code = 'en' WHERE id = $1`, [u]);
    stub.plan.set(FLOW, ['hang']);
    const t0 = Date.now(); const seen0 = stub.seen.length;
    await fan('payment.success', [u]);                                       // the relay transaction's half
    expect(Date.now() - t0).toBeLessThan(2_000);
    expect(stub.seen.length).toBe(seen0);
    const flows0 = stub.of(FLOW).length;
    const tick = job.tick(relay, clock);                                     // the dispatch half: the stub hangs
    for (let i = 0; i < 60 && stub.of(FLOW).length === flows0; i += 1) await new Promise((r) => setTimeout(r, 50));
    expect(stub.of(FLOW).length).toBe(flows0 + 1);                           // the request is in flight now
    const sms = (await row(u, 'payment.success', 'sms'))[0];
    // in flight: the row is LEASED (queued, attempt counted, next_attempt_at ahead) and NOT locked — another session can lock it at once
    expect([sms.status, sms.attempts]).toEqual(['queued', 1]);
    const c = await admin.connect();
    try {
      await c.query('BEGIN'); await c.query(`SET LOCAL lock_timeout = '200ms'`);
      await expect(c.query(`SELECT id FROM notifications WHERE id = $1 FOR UPDATE NOWAIT`, [sms.id])).resolves.toBeTruthy();
      await c.query('ROLLBACK');
    } finally { c.release(); }
    const tally = await tick;                                                // the sender's own timeout (4 s) settles it, retryable
    expect(tally.errors).toBe(0);
    const after = (await row(u, 'payment.success', 'sms'))[0];
    expect([after.status, after.failure_reason, after.attempts]).toEqual(['failed', 'notifier_unavailable', 1]);
    expect(after.next_attempt_at).not.toBeNull();
  }, 30_000);

  /* ======================================================================================================== */
  it('I4 · a routine EMAIL primary whose receipt says FAILED takes exactly ONE SMS fallback; a replayed receipt adds none', async () => {
    clock = NOON_IST;
    await fan(ROUTINE_EVENT, [routineUser]);
    let rows = await rowsOf(routineUser, ROUTINE_EVENT);
    expect(rows.map((r: any) => [r.channel, r.status, r.suppressed_reason])).toEqual(expect.arrayContaining([
      ['email', 'queued', null], ['inapp', 'sent', null], ['sms', 'suppressed', 'routine_collapsed']]));
    await job.tick(relay, clock);
    const email = (await row(routineUser, ROUTINE_EVENT, 'email'))[0];
    expect(email.status).toBe('sent');
    // the SES "Delivery failed" event for that message (a Reject), through the signed SNS path
    const fail = () => receipts.ses(post(signedSns({ eventType: 'Reject', mail: { messageId: email.provider_msg_ref } })));
    await expect(fail()).resolves.toEqual({ data: { outcome: 'failed' } });
    rows = await rowsOf(routineUser, ROUTINE_EVENT);
    const smsRows = rows.filter((r: any) => r.channel === 'sms');
    expect(smsRows.map((r: any) => [r.status, r.suppressed_reason])).toEqual([['suppressed', 'routine_collapsed'], ['queued', null]]);
    expect(new Set(rows.map((r: any) => r.fanout_key)).size).toBe(1);        // one delivery instance
    await expect(fail()).resolves.toEqual({ data: { outcome: 'unchanged' } });
    expect((await row(routineUser, ROUTINE_EVENT, 'sms'))).toHaveLength(2);   // no second fallback
    await job.tick(relay, clock);
    expect((await row(routineUser, ROUTINE_EVENT, 'sms')).map((r: any) => r.status)).toEqual(['suppressed', 'sent']);
    // a routine notice is never RETRIED on the ladder (Q24's fallback is its retry): a 5xx on its SMS is final
  });

  it('I4b · a routine row is never retried: a transient failure of the fallback SMS is final (no next_attempt_at)', async () => {
    clock = NOON_IST;
    const u = randomUUID(); await makeUser(admin, u);
    await admin.query(`UPDATE users SET language_code = 'en', email = $2, email_verified_at = now() WHERE id = $1`, [u, emailOf(u)]);
    await fan(ROUTINE_EVENT, [u]);
    stub.plan.set(SES, [{ status: 503, body: { message: 'unavailable' } }]);
    await job.tick(relay, clock);
    const email = (await row(u, ROUTINE_EVENT, 'email'))[0];
    expect([email.status, email.failure_reason, email.next_attempt_at]).toEqual(['failed', 'notifier_unavailable', null]);
    // …and its ONE SMS fallback was queued instead
    expect((await row(u, ROUTINE_EVENT, 'sms')).map((r: any) => r.status)).toEqual(['suppressed', 'queued']);
  });

  /* ======================================================================================================== */
  it('I5 · the day\'s SMS budget exhausted: a notice is `suppressed · budget`; the delivery CODE still goes; the 100 % notice is raised once', async () => {
    clock = NOON_IST;
    const day = budgetDayOf(NOON_IST, 'Asia/Kolkata');
    await admin.query(`INSERT INTO sms_spend_daily (day, scope, estimated_paise) VALUES ($1::date, 'platform', 100000)
                       ON CONFLICT (day, scope) DO UPDATE SET estimated_paise = 100000`, [day]);
    const u = randomUUID(); await makeUser(admin, u);
    await admin.query(`UPDATE users SET language_code = 'en' WHERE id = $1`, [u]);
    await fan('payment.success', [u]);
    const flowsBefore = stub.of(FLOW).length;
    await job.tick(relay, clock);
    const sms = (await row(u, 'payment.success', 'sms'))[0];
    expect([sms.status, sms.suppressed_reason, sms.attempts]).toEqual(['suppressed', 'budget', 0]);
    expect(stub.of(FLOW).length).toBe(flowsBefore);                          // nothing reached MSG91
    // the delivery code (a CODE — exempt at the cap, D-8) through the OTP sender, metered by the same budget
    const otpSender = new Msg91SmsSender({ ...config.sms.msg91, baseUrl: stub.url }, resilience, budget);
    const otpBefore = stub.of(OTP).length;
    await otpSender.sendOtp('+910000000002', { code: '123456', ttlMin: 10, purpose: 'parcel_delivery', locale: 'en' }, 'Your delivery code is 123456');
    expect(stub.of(OTP).length).toBe(otpBefore + 1);
    expect(stub.of(OTP).slice(-1)[0].body.template_id).toBe('DLT-DELIVERY-CODE');
    const d = (await admin.query(`SELECT refused, exempt_sends, alert_cap_at IS NOT NULL AS cap FROM sms_spend_daily WHERE day = $1::date`, [day])).rows[0];
    expect(d.refused).toBeGreaterThanOrEqual(1); expect(d.exempt_sends).toBeGreaterThanOrEqual(1); expect(d.cap).toBe(true);
    const n = (await admin.query(`SELECT count(*)::int AS n FROM platform_ops_notices WHERE kind = 'sms_budget_100' AND ref_id = $1`, [derivedRef(`sms_budget_100:${day}`)])).rows[0].n;
    expect(n).toBe(1);
    // a second refusal the same day raises nothing new
    await fan('payment.success', [u]); await job.tick(relay, clock);
    expect((await admin.query(`SELECT count(*)::int AS n FROM platform_ops_notices WHERE kind = 'sms_budget_100' AND ref_id = $1`, [derivedRef(`sms_budget_100:${day}`)])).rows[0].n).toBe(1);
    await admin.query(`DELETE FROM sms_spend_daily WHERE day = $1::date`, [day]);
  });

  /* ======================================================================================================== */
  it('I6 · an SES bounce through a SIGNED SNS message suppresses the address (its hash only) and the next email; a bad signature is refused', async () => {
    clock = NOON_IST;
    await fan('payment.success', [bouncer]);
    await job.tick(relay, clock);
    const email = (await row(bouncer, 'payment.success', 'email')).slice(-1)[0];
    expect(email.status).toBe('sent');
    const bounce = { eventType: 'Bounce', mail: { messageId: email.provider_msg_ref }, bounce: { bounceType: 'Permanent', bouncedRecipients: [{ emailAddress: emailOf(bouncer) }] } };
    // a forged / tampered message is refused and changes nothing
    await expect(receipts.ses(post(signedSns(bounce, { tamper: true })))).rejects.toMatchObject({ httpStatus: 403 });
    expect((await admin.query(`SELECT count(*)::int AS n FROM email_suppressions`)).rows[0].n).toBe(0);
    expect((await row(bouncer, 'payment.success', 'email')).slice(-1)[0].status).toBe('sent');
    // the real one
    await expect(receipts.ses(post(signedSns(bounce)))).resolves.toEqual({ data: { outcome: 'failed' } });
    const after = (await row(bouncer, 'payment.success', 'email')).slice(-1)[0];
    expect([after.status, after.failure_reason]).toEqual(['failed', 'bounced']);
    const sup = (await admin.query(`SELECT address_hash, reason, source FROM email_suppressions`)).rows;
    expect(sup).toEqual([{ address_hash: expect.stringMatching(/^[0-9a-f]{64}$/), reason: 'bounce', source: 'ses' }]);
    expect(JSON.stringify(sup)).not.toContain('example.invalid');           // never the address
    // the next email to that address is suppressed, and SES never sees it
    const sesBefore = stub.of(SES).length;
    await fan('payment.success', [bouncer]);
    await job.tick(relay, clock);
    const next = (await row(bouncer, 'payment.success', 'email')).slice(-1)[0];
    expect([next.status, next.suppressed_reason]).toEqual(['suppressed', 'address_suppressed']);
    expect(stub.of(SES).length).toBe(sesBefore);
  });

  it('I6b · the MSG91 DLR: a wrong secret is refused; a delivered report delivers the row', async () => {
    const sms = (await row(verified, 'payment.success', 'sms'))[0];
    const dlr = { data: [{ requestId: sms.provider_msg_ref, report: [{ status: '1' }] }] };
    await expect(receipts.msg91(post(dlr), 'wrong-secret')).rejects.toMatchObject({ httpStatus: 403 });
    await expect(receipts.msg91(post(dlr), 'itest-dlr-secret-0123456789abcdef0123')).resolves.toEqual({ data: { outcomes: ['delivered'] } });
    expect((await row(verified, 'payment.success', 'sms'))[0].status).toBe('delivered');
  });

  /* ======================================================================================================== */
  it('I7 · the staff invite SMS is sent under MSG91 on ITS OWN DLT template, variables by name, never the words', async () => {
    const inviter = randomUUID(); await makeUser(admin, inviter);
    const kek = resolveKek('', false);
    const id = randomUUID(); const token = randomUUID().replace(/-/g, '') + 'abcdefghijk';
    const c = await admin.connect();
    try {
      // the invite as TeamService writes it (the inviter-session trigger is not this suite's subject — off for this one insert)
      await c.query('BEGIN'); await c.query('SET LOCAL session_replication_role = replica');
      await c.query(
        `INSERT INTO staff_invites (id, tenant_id, phone, role_id, invited_by, language_code, channel, token_hash, token_sealed, expires_at)
         SELECT $1, $2, '+910000000003', r.id, $3, 'en', 'sms', encode(sha256(convert_to($4, 'UTF8')), 'hex'), $5, now() + interval '7 days' FROM roles r WHERE r.code = 'tenant_staff'`,
        [id, tenant, inviter, token, sealEnvelope(kek, token, `staff_invite:${id}`)]);
      await c.query('COMMIT');
    } catch (e) { await c.query('ROLLBACK'); throw e; } finally { c.release(); }
    const sms = new Msg91SmsSender({ ...config.sms.msg91, baseUrl: stub.url }, resilience, budget);
    const handler = new StaffInvitedHandler(uow, new VerificationTeamRepository(replica as any), new UiMessageRepository(replica as any), sms, kek, 'https://console.example.test');
    const before = stub.of(FLOW).length;
    await handler.handle({ id: randomUUID(), tenantId: tenant, aggregateType: 'staff_invite', aggregateId: id, eventType: 'tenancy.staff_invited', payload: { v: 1, inviteId: id } } as never, undefined as never);
    const sent = stub.of(FLOW).slice(before);
    expect(sent).toHaveLength(1);
    expect(sent[0].body.template_id).toBe('DLT-STAFF-INVITE-LINK');
    const r = sent[0].body.recipients[0];
    expect(r.mobiles).toBe('910000000003');
    expect(r.org).toBe('Sabar Dairy');
    expect(r.link).toBe(`https://console.example.test/invite?t=${token}`);
    expect(JSON.stringify(sent[0].body)).not.toMatch(/"(body|message|text)"/);
    const inv = (await admin.query(`SELECT sent_at IS NOT NULL AS sent, token_sealed IS NULL AS cleared FROM staff_invites WHERE id = $1`, [id])).rows[0];
    expect(inv).toEqual({ sent: true, cleared: true });
  });
});
