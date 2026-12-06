// modules/communication/__tests__/notify1c-consent-sender.integration.spec.ts · PC-56 NOTIFY-1c · live.
//
// Real PG16 (the harness's fresh database), the fan-out as kv_app under RLS, the dispatch job on a pool that LOGS IN as kv_relay, and Amazon
// SES v2 (the real AWS SDK) + MSG91 as STUBS ON 127.0.0.1. No real network.
//   C1  D-11 · a promotional email carries the signed link + List-Unsubscribe / List-Unsubscribe-Post; a transactional one carries the
//       manage-notifications link and NO such header. GET (preview) writes nothing; POST withdraws the marketing consent (`email_link`),
//       once (a replay records nothing); the NEXT promotion is suppressed, a transactional notice is still sent; Undo grants it again.
//   C2  D-11 · a tampered token is a 400 and an expired one a 410 — nothing is recorded; a browser GET is sent to the storefront page.
//   C3  D-10 · opting out of a locked code is the typed 409 (its i18n key and class); a STALE locked opt-out row (from before 0253) does not
//       stop the send.
//   C4  D-12 · email sender: register → pending (SES CreateEmailIdentity, DKIM tokens) → "Check now" (stub DKIM SUCCESS) → verified; used
//       ONLY with `tenant_own_sender` on; another tenant cannot see or write it (RLS); the admin realm's disable → the platform sender again.
//   C5  D-12 · SMS header: pending until two DIFFERENT operators verify it (the database refuses one person, and refuses the tenant role);
//       the header is used only once verified AND the flag is on.
import { randomUUID } from 'node:crypto';
import { createServer, IncomingMessage, Server, ServerResponse } from 'node:http';
import { AddressInfo } from 'node:net';
import { Pool } from 'pg';
import { makeTenant, makeUser } from '../../../../test/helpers/fixtures';
import { allowDeliveryChannels } from '../../../../test/helpers/delivery-channels';
import { testResetSmsBudgetDay } from '../../../../test/helpers/sms-budget-day';
import { tamperBase64url } from '../../../../test/helpers/tamper';   // PC-56 FOLLOW-1e: a tamper that always changes the MAC's bytes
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
import { AuditWriter } from '../../../core/audit/audit.writer';
import { SmsBudgetService, budgetDayOf } from '../../../core/notify/sms-budget';
import { PlatformOpsNotices } from '../../../core/notify/ops-notice';
import { UiMessageRepository } from '../../../core/i18n/ui-message.repository';
import { ConsentService } from '../../identity/services/consent.service';
import { ConsentRepository } from '../../identity/repositories/consent.repository';
import { NoopNotificationGateway } from '../gateway/noop.gateway';
import { PushSender } from '../gateway/push-sender.port';
import { buildChannelRouter, buildSesIdentityClient } from '../gateway/gateway.provider';
import { PushDeviceRepository } from '../repositories/push-device.repository';
import { NotificationEventRepository } from '../repositories/notification-event.repository';
import { NotificationTemplateRepository } from '../repositories/notification-template.repository';
import { NotificationPreferenceRepository } from '../repositories/notification-preference.repository';
import { QuietHoursRepository } from '../repositories/quiet-hours.repository';
import { NotificationRepository } from '../repositories/notification.repository';
import { TenantSenderRepository } from '../repositories/tenant-sender.repository';
import { NotificationService, TENANT_OWN_SENDER_FLAG } from '../services/notification.service';
import { PreferenceService } from '../services/preference.service';
import { UnsubscribeService } from '../services/unsubscribe.service';
import { TenantSenderService } from '../services/tenant-sender.service';
import { NotificationDispatchCadenceJob } from '../jobs/notification-dispatch.cadence-job';
import { UnsubscribeController } from '../controllers/v1/unsubscribe.controller';
import { signUnsubscribeToken } from '../domain/unsubscribe-token';
import { CannotOptOutError, UnsubscribeTokenRefusedError } from '../domain/communication.errors';

const APP_URL = process.env.DATABASE_URL;
const ADMIN_URL = process.env.DATABASE_ADMIN_URL;
const run = APP_URL && ADMIN_URL ? describe : describe.skip;

/* ---------------------------------------------------------------------------------------------------------- */
/* THE STUB PROVIDERS (127.0.0.1 only)                                                                         */
/* ---------------------------------------------------------------------------------------------------------- */
type Reply = { status: number; body: unknown };
interface Seen { method: string; path: string; headers: IncomingMessage['headers']; body: any }
class Stub {
  server!: Server; url = '';
  seen: Seen[] = [];
  /** the DKIM status GetEmailIdentity answers, per domain */
  dkim = new Map<string, 'PENDING' | 'SUCCESS' | 'FAILED'>();
  private n = 0;
  async start(): Promise<void> {
    this.server = createServer((req, res) => this.handle(req, res));
    await new Promise<void>((r) => this.server.listen(0, '127.0.0.1', () => r()));
    this.url = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }
  async stop(): Promise<void> { this.server.closeAllConnections?.(); await new Promise<void>((r) => this.server.close(() => r())); }
  of(method: string, path: string): Seen[] { return this.seen.filter((s) => s.method === method && s.path === path); }
  private handle(req: IncomingMessage, res: ServerResponse) {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      const path = decodeURIComponent((req.url ?? '').split('?')[0]);
      let body: unknown = raw; try { body = JSON.parse(raw); } catch { /* keep text */ }
      const method = req.method ?? 'GET';
      this.seen.push({ method, path, headers: req.headers, body });
      const reply = this.answer(method, path, body);
      res.writeHead(reply.status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(reply.body));
    });
  }
  private identity(domain: string) {
    const status = this.dkim.get(domain) ?? 'PENDING';
    const tokens = ['a', 'b', 'c'].map((x) => `${x}${domain.replace(/[^a-z0-9]/g, '').slice(0, 10)}tok`);
    return { IdentityType: 'DOMAIN', VerifiedForSendingStatus: status === 'SUCCESS', DkimAttributes: { SigningEnabled: true, Status: status, Tokens: tokens } };
  }
  private answer(method: string, path: string, body: any): Reply {
    this.n += 1;
    if (path === '/api/v5/flow') return { status: 200, body: { type: 'success', request_id: `msg91-req-${this.n}` } };
    if (path === '/v2/email/outbound-emails') return { status: 200, body: { MessageId: `ses-${this.n}-${randomUUID().slice(0, 8)}` } };
    if (method === 'POST' && path === '/v2/email/identities') {
      const d = String(body?.EmailIdentity ?? '');
      if (!this.dkim.has(d)) this.dkim.set(d, 'PENDING');
      return { status: 200, body: this.identity(d) };
    }
    const m = /^\/v2\/email\/identities\/(.+)$/.exec(path);
    if (method === 'GET' && m) return this.dkim.has(m[1]) ? { status: 200, body: this.identity(m[1]) } : { status: 404, body: { message: 'not found' } };
    return { status: 404, body: {} };
  }
}

class NoPush implements PushSender { readonly providerCode = 'none'; async send() { return { sent: 0, invalidTokens: [] }; } }

const NOON_IST = new Date('2026-12-05T06:30:00Z');   // 12:00 IST — outside every quiet window
const PROMO_EVENT = 'itest.notify1c_promo';
const SES = '/v2/email/outbound-emails'; const FLOW = '/api/v5/flow';
const SECRET = 'itest-unsubscribe-key-0123456789abcdef0123';
const API_BASE = 'https://api.example.invalid'; const WEB_BASE = 'https://shop.example.invalid';

run('NOTIFY-1c · consent, unsubscribe, locked notices, the tenant\'s own sender (integration: real Postgres + RLS, dispatch as kv_relay, SES/MSG91 stubbed on 127.0.0.1)', () => {
  const stub = new Stub();
  let admin: Pool; let relay: Pool; let pools: PgPoolProvider; let uow: PgUnitOfWork;
  let spine: NotificationService; let job: NotificationDispatchCadenceJob; let config: AppConfig;
  let unsub: UnsubscribeService; let ctrl: UnsubscribeController; let prefsSvc: PreferenceService; let senders: TenantSenderService;
  let flagCache: InMemoryCacheService; let resilience: ResilienceService;
  const clock = NOON_IST;
  const tenant = randomUUID(); const otherTenant = randomUUID();
  const member = randomUUID(); const staleMember = randomUUID(); const admin1 = randomUUID();
  const op1 = randomUUID(); const op2 = randomUUID();
  const DOMAIN = `coop-${tenant.slice(0, 6)}.example.invalid`;
  const emailOf = (u: string) => `member-${u.slice(0, 8)}@example.invalid`;
  const restore: Array<() => Promise<void>> = [];

  const fan = (eventCode: string, recipients: string[], payload: Record<string, unknown> = {}) =>
    uow.run(tenant, (tx) => spine.fanout(tx, { tenantId: tenant, eventCode, recipients, payload, dedupeKey: `evt-${randomUUID()}` }));
  const latest = async (u: string, event: string, channel: string) => (await admin.query(
    `SELECT id, status::text AS status, suppressed_reason, failure_reason FROM notifications WHERE user_id = $1 AND event_code = $2 AND channel = $3 ORDER BY created_at DESC LIMIT 1`,
    [u, event, channel])).rows[0];
  const mailsTo = (u: string) => stub.of('POST', SES).filter((s) => s.body?.Destination?.ToAddresses?.[0] === emailOf(u));
  const lastMailTo = (u: string) => mailsTo(u).at(-1);
  const headerOf = (mail: Seen | undefined, name: string) => (mail?.body?.Content?.Simple?.Headers ?? []).find((h: { Name: string }) => h.Name === name)?.Value as string | undefined;
  const tokenFrom = (mail: Seen | undefined) => decodeURIComponent(/[?&]t=([^>&\s]+)/.exec(headerOf(mail, 'List-Unsubscribe') ?? '')![1]);
  const consentRows = async (u: string) => (await admin.query(`SELECT granted, channel FROM consents WHERE user_id = $1 AND purpose_code = 'marketing' ORDER BY created_at, id`, [u])).rows;
  const req = (accept = 'application/json') => ({ headers: { accept }, ip: '127.0.0.1', socket: { remoteAddress: '127.0.0.1' } }) as never;
  const res = () => { const r = { headers: {} as Record<string, string>, redirected: null as null | [number, string],
    setHeader(k: string, v: string) { this.headers[k] = v; }, redirect(code: number, url: string) { this.redirected = [code, url]; } }; return r; };
  async function setOwnSenderFlag(on: boolean): Promise<void> {
    await admin.query(`UPDATE feature_flags SET is_enabled = $2, rollout_pct = 0, rules = $3::jsonb WHERE key = $1`,
      [TENANT_OWN_SENDER_FLAG, on, JSON.stringify(on ? { tenant_ids: [tenant] } : {})]);
    await flagCache.del(`flag:${TENANT_OWN_SENDER_FLAG}`);
  }
  /** the ADMIN realm's grant (kv_admin, column UPDATE on the operator columns only) — apps/admin-api messaging-senders-ops does exactly this */
  async function asKvAdmin<T>(sql: string, params: unknown[]): Promise<T[]> {
    const c = await admin.connect();
    try {
      await c.query('BEGIN'); await c.query('SET LOCAL ROLE kv_admin');
      const r = await c.query(sql, params); await c.query('COMMIT'); return r.rows as T[];
    } catch (e) { await c.query('ROLLBACK'); throw e; } finally { c.release(); }
  }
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

  beforeAll(async () => {
    await stub.start();
    admin = new Pool({ connectionString: ADMIN_URL });
    let relayUrl = process.env.RELAY_TEST_DATABASE_URL;
    if (!relayUrl) {
      await admin.query(`ALTER ROLE kv_relay WITH LOGIN PASSWORD 'dev'`);
      const u = new URL(APP_URL as string); u.username = 'kv_relay'; u.password = 'dev'; relayUrl = u.toString();
    }
    relay = new Pool({ connectionString: relayUrl, max: 4, application_name: 'notify1c-dispatch' });
    expect((await relay.query(`SELECT current_user AS u`)).rows[0].u).toBe('kv_relay');

    await makeTenant(admin, tenant, 'Test Dairy Co-op');
    await makeTenant(admin, otherTenant, 'Other Coop');
    restore.push(await allowDeliveryChannels(admin, [tenant], ['notify_sms', 'notify_email']));
    const sf = (await admin.query(`SELECT is_enabled, rollout_pct, rules FROM feature_flags WHERE key = $1`, [TENANT_OWN_SENDER_FLAG])).rows[0];
    expect(sf.is_enabled).toBe(false);                                         // 0253 ships it OFF
    restore.push(async () => { await admin.query(`UPDATE feature_flags SET is_enabled = $2, rollout_pct = $3, rules = $4::jsonb WHERE key = $1`, [TENANT_OWN_SENDER_FLAG, sf.is_enabled, sf.rollout_pct, JSON.stringify(sf.rules ?? {})]); });
    for (const u of [member, staleMember, admin1]) {
      await makeUser(admin, u);
      await admin.query(`UPDATE users SET language_code = 'en', email = $2, email_verified_at = now() WHERE id = $1`, [u, emailOf(u)]);
    }
    const before = (await admin.query(`SELECT default_value FROM setting_definitions WHERE key = 'notify.sms_price_paise_per_segment'`)).rows[0].default_value;
    await admin.query(`UPDATE setting_definitions SET default_value = '25'::jsonb WHERE key = 'notify.sms_price_paise_per_segment'`);
    restore.push(async () => { await admin.query(`UPDATE setting_definitions SET default_value = $1::jsonb WHERE key = 'notify.sms_price_paise_per_segment'`, [JSON.stringify(before)]); });
    await registerDlt('payment.success', 'en', 'DLT-PAYMENT-SUCCESS-EN');

    // a PROMOTIONAL event sent by email (opt-in per channel + the marketing consent — STORE-4c D2) — the fixture for C1
    await admin.query(`INSERT INTO notification_events (code, default_name, priority, default_channels, user_can_opt_out, batchable)
                       VALUES ($1, 'itest promotion', 'promotional', '["email"]'::jsonb, true, false) ON CONFLICT (code) DO NOTHING`, [PROMO_EVENT]);
    const body = 'This week: fresh seed offers.';
    const t = (await admin.query(`INSERT INTO notification_templates (event_code, channel, language_code, tenant_id, subject, body, is_active, lifecycle_status)
                                  VALUES ($1, 'email', 'en', NULL, 'Offers', $2, true, 'approved') RETURNING id`, [PROMO_EVENT, body])).rows[0];
    const v = (await admin.query(`INSERT INTO notification_template_versions (template_id, tenant_id, event_code, channel, language_code, version_no, subject, body, body_sha256, lifecycle, needs_second_person, approved_at, reason)
                                  VALUES ($1, NULL, $2, 'email', 'en', 1, 'Offers', $3, encode(sha256(convert_to($3, 'UTF8')), 'hex'), 'approved', false, now(), 'itest') RETURNING id`, [t.id, PROMO_EVENT, body])).rows[0];
    await admin.query(`UPDATE notification_templates SET serving_version_id = $2 WHERE id = $1`, [t.id, v.id]);
    await admin.query(`INSERT INTO notification_preferences (user_id, event_code, channel, is_enabled) VALUES ($1, $2, 'email', true)`, [member, PROMO_EVENT]);
    await admin.query(`INSERT INTO consents (user_id, purpose_code, version, granted, channel) VALUES ($1, 'marketing', 'v1', true, 'app')`, [member]);

    config = new AppConfig({
      NODE_ENV: 'test', DATABASE_URL: APP_URL, JWT_ACCESS_SECRET: 'itest-secret-itest-secret', AUTH_HASH_PEPPER: 'itest-pepper-itest-pepper-32x!!', SHARD_COUNT: '1',
      SMS_PROVIDER: 'msg91', MSG91_AUTH_KEY: 'itest-msg91-key', MSG91_SENDER_ID: 'KRSHLY', MSG91_OTP_TEMPLATE_ID: 'DLT-OTP-LOGIN', MSG91_BASE_URL: stub.url,
      MSG91_TEMPLATE_ID_PARCEL_DELIVERY: 'DLT-DELIVERY-CODE', MSG91_DLR_WEBHOOK_SECRET: 'itest-dlr-secret-0123456789abcdef0123',
      EMAIL_PROVIDER: 'ses', SES_REGION: 'ap-south-1', SES_FROM_ADDRESS: 'notify@mail.example.invalid', SES_CONFIGURATION_SET: 'kv-notify-itest',
      SES_EVENTS_TOPIC_ARN: 'arn:aws:sns:ap-south-1:000000000000:kv-ses-itest', SES_ENDPOINT: stub.url, SES_ACCESS_KEY_ID: 'itest-access-key', SES_SECRET_ACCESS_KEY: 'itest-secret-key',
      NOTIFY_UNSUBSCRIBE_SECRET: SECRET, NOTIFY_PUBLIC_API_URL: API_BASE, NOTIFY_WEB_BASE_URL: WEB_BASE,
    });
    pools = new PgPoolProvider(config);
    const shards = new ShardRouter(config);
    uow = new PgUnitOfWork(pools, shards);
    const replica = new PgReadReplicaProvider(pools, shards);
    const metrics = new PromMetrics();
    resilience = new ResilienceService(metrics);
    const repo = new NotificationRepository(replica as any);
    const outbox = new PgOutboxWriter();
    const audit = new AuditWriter(pools);
    flagCache = new InMemoryCacheService();
    const flags = new FlagsService(pools, flagCache);
    const consents = new ConsentService(uow, outbox, new ConsentRepository(replica as any));
    const events = new NotificationEventRepository(replica as any);
    const templates = new NotificationTemplateRepository(replica as any);
    const prefRepo = new NotificationPreferenceRepository(replica as any);
    const quiet = new QuietHoursRepository(replica as any);
    const senderRepo = new TenantSenderRepository();
    spine = new NotificationService(uow, outbox, metrics, new NoopNotificationGateway(config), new NoPush(), new PushDeviceRepository(replica as any),
      events, templates, prefRepo, quiet, repo, flags, () => clock, consents,
      buildChannelRouter(config, resilience), new SmsBudgetService(uow, metrics), new PlatformOpsNotices(uow),
      config.notifyLinks, senderRepo, new UiMessageRepository(replica as any));
    job = new NotificationDispatchCadenceJob(metrics, spine, repo);
    unsub = new UnsubscribeService(uow, outbox, audit, metrics, config, consents);
    ctrl = new UnsubscribeController(unsub, config);
    const idem = { remember: (_k: string, _u: string | undefined, _e: string, fn: () => Promise<unknown>) => fn() } as never;
    prefsSvc = new PreferenceService(uow, outbox, events, prefRepo, quiet, audit, idem, templates, flags);
    senders = new TenantSenderService(uow, outbox, audit, idem, senderRepo, buildSesIdentityClient(config, resilience));
  }, 60_000);

  afterAll(async () => {
    for (const r of restore.reverse()) await r().catch(() => undefined);
    if (admin) await testResetSmsBudgetDay(admin, budgetDayOf(NOON_IST, 'Asia/Kolkata'));   // HARDEN-2: sms_spend_daily refuses DELETE (0268)
    await stub.stop(); await pools?.onModuleDestroy(); await relay?.end(); await admin?.end();
  });

  /* ======================================================================================================== */
  it('C1 · promotional email: link + one-click headers; unsubscribe (POST) records email_link once; the next promotion is suppressed, a transactional one still goes; Undo restores', async () => {
    await fan(PROMO_EVENT, [member]);
    await fan('payment.success', [member]);
    expect((await job.tick(relay, clock)).errors).toBe(0);
    const promo = mailsTo(member).find((m) => m.body.Content.Simple.Subject.Data === 'Offers');
    const trans = mailsTo(member).find((m) => m.body.Content.Simple.Subject.Data !== 'Offers');
    expect(promo).toBeDefined(); expect(trans).toBeDefined();
    // ONLY the promotion carries the RFC 8058 pair; its body ends with the en footer and the storefront link
    expect(headerOf(promo, 'List-Unsubscribe')).toMatch(/^<https:\/\/api\.example\.invalid\/v1\/notifications\/unsubscribe\?t=[A-Za-z0-9_.%-]+>$/);
    expect(headerOf(promo, 'List-Unsubscribe-Post')).toBe('List-Unsubscribe=One-Click');
    expect(promo!.body.Content.Simple.Body.Text.Data).toMatch(/Stop these emails: https:\/\/shop\.example\.invalid\/unsubscribe\?t=[^&\s]+&lang=en$/);
    expect(trans!.body.Content.Simple.Headers).toBeUndefined();
    expect(trans!.body.Content.Simple.Body.Text.Data).toMatch(/Manage your notifications: https:\/\/shop\.example\.invalid\/account\/preferences$/);

    const t = tokenFrom(promo);
    // GET (a mail scanner following the link) writes NOTHING
    const before = (await consentRows(member)).length;
    const r1 = res();
    expect((await ctrl.preview(t, req(), r1 as never))!.data).toMatchObject({ category: 'promotional', unsubscribed: false, changed: false });
    expect(r1.headers['Cache-Control']).toBe('no-store');
    expect((await consentRows(member)).length).toBe(before);
    // POST — the act, recorded with channel email_link; a replay changes nothing
    expect((await ctrl.unsubscribe(t, req(), res() as never)).data).toMatchObject({ unsubscribed: true, changed: true });
    expect((await ctrl.unsubscribe(t, req(), res() as never)).data).toMatchObject({ unsubscribed: true, changed: false });
    expect((await consentRows(member)).slice(before)).toEqual([{ granted: false, channel: 'email_link' }]);
    const audit = (await admin.query(`SELECT action, actor_role FROM audit_log WHERE actor_user_id = $1 AND action LIKE 'communication.promotional.%'`, [member])).rows;
    expect(audit).toEqual([{ action: 'communication.promotional.unsubscribe', actor_role: 'email_link' }]);
    expect((await admin.query(`SELECT count(*)::int AS n FROM outbox_events WHERE event_type = 'comm.promotional_unsubscribed' AND aggregate_id = $1`, [member])).rows[0].n).toBe(1);

    // the NEXT promotion is suppressed (no consent); a transactional notice is still sent
    const sentBefore = mailsTo(member).length;
    await fan(PROMO_EVENT, [member]);
    await fan('payment.success', [member]);
    await job.tick(relay, clock);
    expect(await latest(member, PROMO_EVENT, 'email')).toMatchObject({ status: 'suppressed', suppressed_reason: 'no_consent' });
    expect(await latest(member, 'payment.success', 'email')).toMatchObject({ status: 'sent' });
    expect(mailsTo(member).slice(sentBefore).map((m) => m.body.Content.Simple.Subject.Data).includes('Offers')).toBe(false);
    expect(mailsTo(member).length).toBe(sentBefore + 1);

    // Undo grants it again (the person's own click) — and the next promotion goes
    expect((await ctrl.undo(t, req(), res() as never)).data).toMatchObject({ unsubscribed: false, changed: true });
    expect((await consentRows(member)).slice(before)).toEqual([{ granted: false, channel: 'email_link' }, { granted: true, channel: 'email_link' }]);
    await fan(PROMO_EVENT, [member]);
    await job.tick(relay, clock);
    expect(await latest(member, PROMO_EVENT, 'email')).toMatchObject({ status: 'sent' });
  });

  it('C2 · a tampered token is 400, an expired one 410 — nothing recorded; a browser GET is sent to the storefront landing page', async () => {
    const good = signUnsubscribeToken(SECRET, { userId: member, tenantId: tenant, now: clock });
    const [payload, mac] = good.split('.');
    const forged = Buffer.from(JSON.stringify({ v: 1, u: staleMember, t: tenant, c: 'promotional', e: 9_999_999_999 })).toString('base64url');
    const expired = signUnsubscribeToken(SECRET, { userId: member, tenantId: tenant, now: new Date(Date.now() - 100 * 86_400_000) });
    const before = (await consentRows(member)).length + (await consentRows(staleMember)).length;
    for (const [tok, status] of [[`${forged}.${mac}`, 400], [`${payload}.${tamperBase64url(mac)}`, 400], [payload, 400], [expired, 410]] as const) {
      const e = await ctrl.unsubscribe(tok, req(), res() as never).catch((x) => x);
      expect(e).toBeInstanceOf(UnsubscribeTokenRefusedError);
      expect([tok.slice(0, 12), (e as { httpStatus: number }).httpStatus]).toEqual([tok.slice(0, 12), status]);
    }
    expect((await consentRows(member)).length + (await consentRows(staleMember)).length).toBe(before);
    const r = res();
    expect(await ctrl.preview(good, req('text/html,application/xhtml+xml'), r as never)).toBeUndefined();
    expect(r.redirected).toEqual([303, `${WEB_BASE}/unsubscribe?t=${encodeURIComponent(good)}`]);
  });

  /* ======================================================================================================== */
  it('C3 · opting out of a locked code is the typed 409; a STALE locked opt-out row does not stop the send', async () => {
    for (const code of ['payout.credited', 'order.confirmed', 'auth.otp']) {
      const e = await prefsSvc.setPreferences(tenant, member, [{ eventCode: code, channel: 'email', isEnabled: false }]).catch((x) => x);
      expect(e).toBeInstanceOf(CannotOptOutError);
      expect([code, e.httpStatus, e.details.i18nKey]).toEqual([code, 409, 'error.NOTIFICATION_CANNOT_OPT_OUT']);
    }
    expect((await admin.query(`SELECT count(*)::int AS n FROM notification_preferences WHERE user_id = $1 AND is_enabled = false`, [member])).rows[0].n).toBe(0);
    const classes = (await admin.query(`SELECT code, opt_out_lock_class FROM notification_events WHERE code IN ('payout.credited','order.confirmed','auth.otp') ORDER BY code`)).rows;
    expect(classes).toEqual([{ code: 'auth.otp', opt_out_lock_class: 'security' }, { code: 'order.confirmed', opt_out_lock_class: 'own_order' }, { code: 'payout.credited', opt_out_lock_class: 'money' }]);

    // a row written before 0253 locked the code (kept, reported — never honoured)
    await admin.query(`INSERT INTO notification_preferences (user_id, event_code, channel, is_enabled) VALUES ($1, 'payment.success', 'email', false), ($1, 'payment.success', 'sms', false)`, [staleMember]);
    await fan('payment.success', [staleMember]);
    await job.tick(relay, clock);
    expect(await latest(staleMember, 'payment.success', 'email')).toMatchObject({ status: 'sent' });
    expect(await latest(staleMember, 'payment.success', 'sms')).toMatchObject({ status: 'sent' });
    expect((await admin.query(`SELECT count(*)::int AS n FROM notification_preferences WHERE user_id = $1 AND is_enabled = false`, [staleMember])).rows[0].n).toBe(2);   // kept
  });

  /* ======================================================================================================== */
  it('C4 · email sender: register → pending → Check now (DKIM SUCCESS) → verified; used only with the flag on; RLS; the admin disable → platform again', async () => {
    const act = { userId: admin1, ip: '127.0.0.1' };
    const reg = await senders.register(tenant, { channel: 'email', displayName: 'Test Dairy Co-op', fromDomain: DOMAIN, fromLocalPart: 'news' }, act);
    expect(reg).toMatchObject({ status: 'pending', dkimStatus: 'PENDING', fromAddress: `news@${DOMAIN}` });
    expect(reg.dnsRecords).toHaveLength(3);
    expect(stub.of('POST', '/v2/email/identities').map((s) => s.body.EmailIdentity)).toContain(DOMAIN);
    // a second live sender on the same channel is refused by name
    await expect(senders.register(tenant, { channel: 'email', displayName: 'Again', fromDomain: `x${DOMAIN}` }, act)).rejects.toMatchObject({ code: 'SENDER_FORM_REFUSED' });

    // PENDING: even with the flag ON, the platform sender
    await setOwnSenderFlag(true);
    await fan('payment.success', [member]);
    await job.tick(relay, clock);
    expect(lastMailTo(member)!.body.FromEmailAddress).toBe('"Test Dairy Co-op via Krishalaya" <notify@mail.example.invalid>');

    // Check now: the stub's DKIM now says SUCCESS → verified (provider move, audited)
    stub.dkim.set(DOMAIN, 'SUCCESS');
    const ver = await senders.refresh(tenant, reg.id, act);
    expect(ver).toMatchObject({ status: 'verified', dkimStatus: 'SUCCESS' });
    expect(stub.of('GET', `/v2/email/identities/${DOMAIN}`).length).toBeGreaterThan(0);
    expect((await admin.query(`SELECT count(*)::int AS n FROM audit_log WHERE entity_id = $1 AND action = 'communication.sender.status'`, [reg.id])).rows[0].n).toBe(1);

    // VERIFIED + flag ON → the tenant's own From
    await fan('payment.success', [member]);
    await job.tick(relay, clock);
    expect(lastMailTo(member)!.body.FromEmailAddress).toBe(`"Test Dairy Co-op" <news@${DOMAIN}>`);
    // VERIFIED + flag OFF → the platform sender
    await setOwnSenderFlag(false);
    await fan('payment.success', [member]);
    await job.tick(relay, clock);
    expect(lastMailTo(member)!.body.FromEmailAddress).toBe('"Test Dairy Co-op via Krishalaya" <notify@mail.example.invalid>');

    // RLS: another tenant can neither see nor write it
    expect(await uow.run(otherTenant, (tx) => tx.query(`SELECT id FROM tenant_messaging_senders WHERE id = $1`, [reg.id]).then((r) => r.rows))).toEqual([]);
    expect(await senders.list(otherTenant)).toEqual({ senders: [], emailVerificationAvailable: true });
    await expect(uow.run(otherTenant, (tx) => tx.query(`UPDATE tenant_messaging_senders SET status = 'failed' WHERE id = $1 RETURNING id`, [reg.id]).then((r) => r.rows))).resolves.toEqual([]);
    await expect(uow.run(otherTenant, (tx) => tx.query(
      `INSERT INTO tenant_messaging_senders (tenant_id, channel, from_domain, from_local_part, display_name, created_by) VALUES ($1, 'email', 'evil.example.invalid', 'x', 'Evil', $2)`, [tenant, admin1]))).rejects.toThrow(/row-level security/);
    // the tenant role cannot pull the kill-switch or name an approver (column grants)
    await expect(uow.run(tenant, (tx) => tx.query(`UPDATE tenant_messaging_senders SET disabled_by = $2 WHERE id = $1`, [reg.id, admin1]))).rejects.toThrow(/permission denied/);

    // THE ADMIN REALM'S KILL-SWITCH (kv_admin): disabled → the platform sender again even with the flag ON; a disabled sender is final
    await setOwnSenderFlag(true);
    await asKvAdmin(`UPDATE tenant_messaging_senders SET status = 'disabled', disabled_by = $2, disabled_at = now(), disabled_reason = 'itest kill-switch', updated_at = now() WHERE id = $1`, [reg.id, op1]);
    await fan('payment.success', [member]);
    await job.tick(relay, clock);
    expect(lastMailTo(member)!.body.FromEmailAddress).toBe('"Test Dairy Co-op via Krishalaya" <notify@mail.example.invalid>');
    await expect(asKvAdmin(`UPDATE tenant_messaging_senders SET status = 'verified', verified_at = now() WHERE id = $1`, [reg.id])).rejects.toThrow(/disabled sender is final/);
    await setOwnSenderFlag(false);
  });

  it('C5 · SMS header: pending until two DIFFERENT operators verify it; used only once verified AND the flag on', async () => {
    const act = { userId: admin1, ip: '127.0.0.1' };
    const reg = await senders.register(tenant, { channel: 'sms', displayName: 'Test Dairy Co-op', smsHeader: 'tstdry' }, act);
    expect(reg).toMatchObject({ status: 'pending', smsHeader: 'TSTDRY' });
    await expect(senders.refresh(tenant, reg.id, act)).rejects.toMatchObject({ code: 'SENDER_ACT_REFUSED' });
    // the tenant role can never verify a header itself
    await expect(uow.run(tenant, (tx) => tx.query(`UPDATE tenant_messaging_senders SET status = 'verified', verified_at = now() WHERE id = $1`, [reg.id]))).rejects.toThrow(/ck_tms_sms_verified_two_people/);
    // lead QA: nor INSERT one already verified / approved — kv_app's INSERT is column-limited to the sender's identity (0253)
    await expect(uow.run(tenant, (tx) => tx.query(`INSERT INTO tenant_messaging_senders (tenant_id, channel, sms_header, display_name, created_by, status, verified_at, verify_requested_by, approved_by)
      VALUES ($1, 'sms', 'FAKEHD', 'Forged', $2, 'verified', now(), gen_random_uuid(), gen_random_uuid())`, [tenant, admin1]))).rejects.toThrow(/permission denied/);

    await setOwnSenderFlag(true);
    const flows = () => stub.of('POST', FLOW).filter((s) => s.body?.template_id === 'DLT-PAYMENT-SUCCESS-EN');
    let n = flows().length;
    await fan('payment.success', [member]);
    await job.tick(relay, clock);
    expect(flows().slice(n).map((s) => s.body.sender)).toEqual(['KRSHLY']);          // pending → the platform header

    // one operator requests, the SAME one cannot approve (maker ≠ checker, the database's rule); a different one can
    await asKvAdmin(`UPDATE tenant_messaging_senders SET verify_requested_by = $2, verify_requested_at = now() WHERE id = $1`, [reg.id, op1]);
    await expect(asKvAdmin(`UPDATE tenant_messaging_senders SET status = 'verified', approved_by = $2, verified_at = now() WHERE id = $1`, [reg.id, op1])).rejects.toThrow(/ck_tms_(sms_verified_two_people|maker_ne_checker)/);
    await asKvAdmin(`UPDATE tenant_messaging_senders SET status = 'verified', approved_by = $2, verified_at = now() WHERE id = $1`, [reg.id, op2]);

    n = flows().length;
    await fan('payment.success', [member]);
    await job.tick(relay, clock);
    expect(flows().slice(n).map((s) => s.body.sender)).toEqual(['TSTDRY']);          // verified + flag on → the tenant's header
    await setOwnSenderFlag(false);
    n = flows().length;
    await fan('payment.success', [member]);
    await job.tick(relay, clock);
    expect(flows().slice(n).map((s) => s.body.sender)).toEqual(['KRSHLY']);          // flag off → the platform header
  });
});
