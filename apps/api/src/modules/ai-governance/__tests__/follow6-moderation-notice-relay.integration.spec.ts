// modules/ai-governance/__tests__/follow6-moderation-notice-relay.integration.spec.ts · PC-56 FOLLOW-6 N-1 — the moderation decision
// notice executor, run the way production runs it: on a pool that LOGS IN AS kv_relay (the ScheduledJobsRunner's role), against a
// database built from the real chain + seeds.
//
// Before 0265 kv_relay held nothing on moderation_action_notices (0112:213), so `run()` raised 42501 at its first statement on every
// tick and no notice was ever delivered — this spec was red then (FOLLOW-6 build notes). It proves, as kv_relay:
//   • a notice whose decision is in force is DELIVERED through the real notification spine, in the claim's transaction;
//   • the backlog rule (lead): a notice whose decision was REVERSED before delivery — a later order on the same listing (a hold
//     released), or a removal overturned on appeal — is settled `refused` with the reason, and nothing is sent for it;
//   • a notice with nobody to tell is `refused` by name; a second tick sends nothing twice;
//   • kv_relay's privileges on the four tables are exactly 0265's columns, and still nothing on subscription_plan_changes (M-1).
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { makeTenant, makeUser, makePublishedListing } from '../../../../test/helpers/fixtures';
import { AppConfig } from '../../../core/config/app-config';
import { PgPoolProvider } from '../../../core/database/pg-pool.provider';
import { ShardRouter } from '../../../core/sharding/shard-router';
import { PgUnitOfWork } from '../../../core/database/unit-of-work.pg';
import { PgReadReplicaProvider } from '../../../core/database/read-replica.pg';
import { PgOutboxWriter } from '../../../core/outbox/outbox.writer.pg';
import { PromMetrics } from '../../../core/observability/metrics.prom';
import { FlagsService } from '../../../core/feature-flags/flags.service';
import { InMemoryCacheService } from '../../../core/cache/cache.service.in-memory';
import { NoopNotificationGateway } from '../../communication/gateway/noop.gateway';
import { NoopPushSender } from '../../communication/gateway/noop-push.sender';
import { PushDeviceRepository } from '../../communication/repositories/push-device.repository';
import { NotificationEventRepository } from '../../communication/repositories/notification-event.repository';
import { NotificationTemplateRepository } from '../../communication/repositories/notification-template.repository';
import { NotificationPreferenceRepository } from '../../communication/repositories/notification-preference.repository';
import { QuietHoursRepository } from '../../communication/repositories/quiet-hours.repository';
import { NotificationRepository } from '../../communication/repositories/notification.repository';
import { NotificationService } from '../../communication/services/notification.service';
import { fanoutKeyOf } from '../../communication/domain/delivery-log';
import { ModerationNoticeDeliveryCadenceJob, MODERATION_NOTICE_EVENT } from '../jobs/moderation-notice-delivery.cadence-job';

const APP_URL = process.env.DATABASE_URL;
const ADMIN_URL = process.env.DATABASE_ADMIN_URL;
const run = APP_URL && ADMIN_URL ? describe : describe.skip;

run('PC-56 FOLLOW-6 N-1 · moderation decision notices are delivered by kv_relay (integration, kv_relay login)', () => {
  let admin: Pool; let relay: Pool; let pools: PgPoolProvider; let job: ModerationNoticeDeliveryCadenceJob;
  const tenant = randomUUID(); const seller = randomUUID(); const operator = randomUUID(); const decider = randomUUID();
  const ids: Record<string, string> = {};
  const BODY = 'Your listing was reviewed by the platform moderation desk.';

  const order = async (listingId: string, action: 'hold' | 'release' | 'remove', agoMins: number) => (await admin.query(
    `INSERT INTO listing_moderation_orders (tenant_id, listing_id, action, source, reason, value_at_stake_minor, actor_admin_id, prior_status, created_at)
     VALUES ($1, $2, $3::varchar, 'spot_audit', 'A spot audit of this listing found a problem worth a decision.', 0, $4,
             CASE WHEN $3::varchar = 'hold' THEN 'published'::listing_status END, now() - make_interval(mins => $5::int)) RETURNING id`,
    [tenant, listingId, action, operator, agoMins])).rows[0].id as string;
  const notice = async (o: { orderId?: string; appealId?: string; recipient: string | null; kind?: 'subject_owner' | 'reporter' }) => (await admin.query(
    `INSERT INTO moderation_action_notices (tenant_id, order_id, appeal_id, recipient_kind, recipient_user_id, body, language_code, appeal_path, idempotency_key)
     VALUES ($1, $2, $3, $4, $5, $6, 'en', '/help/appeal', $7) RETURNING id`,
    [tenant, o.orderId ?? null, o.appealId ?? null, o.kind ?? 'subject_owner', o.recipient, BODY, `f6-${randomUUID()}`])).rows[0].id as string;
  const state = async (id: string) => (await admin.query(
    `SELECT status, detail, attempts, settled_at IS NOT NULL AS settled, notification_event_code FROM moderation_action_notices WHERE id = $1`, [id])).rows[0];
  // the spine's rows for ONE notice: its fan-out key is derived from the notice's idempotency key and the recipient (delivery-log.ts)
  const sentFor = async (noticeId: string) => {
    const m = (await admin.query(`SELECT recipient_user_id AS u, idempotency_key AS k FROM moderation_action_notices WHERE id = $1`, [noticeId])).rows[0];
    return (await admin.query(`SELECT count(*)::int AS n FROM notifications WHERE user_id = $1 AND event_code = $2 AND fanout_key = $3`,
      [m.u, MODERATION_NOTICE_EVENT, fanoutKeyOf(m.k, m.u)])).rows[0].n as number;
  };

  beforeAll(async () => {
    admin = new Pool({ connectionString: ADMIN_URL });
    // the job's pool LOGS IN as kv_relay (production's shape; locally the role's password is 'dev', as notify1b and the relay gate set it)
    let relayUrl = process.env.RELAY_TEST_DATABASE_URL;
    if (!relayUrl) {
      await admin.query(`ALTER ROLE kv_relay WITH LOGIN PASSWORD 'dev'`);
      const u = new URL(APP_URL as string); u.username = 'kv_relay'; u.password = 'dev'; relayUrl = u.toString();
    }
    relay = new Pool({ connectionString: relayUrl, max: 4, application_name: 'follow6-moderation-notices' });

    await makeTenant(admin, tenant, 'Moderated FPO');
    for (const u of [seller, decider]) { await makeUser(admin, u); await admin.query(`UPDATE users SET language_code = 'en' WHERE id = $1`, [u]); }
    const l1 = (await makePublishedListing(admin, { tenantId: tenant, sellerId: seller })).id;
    const l2 = (await makePublishedListing(admin, { tenantId: tenant, sellerId: seller })).id;
    const l3 = (await makePublishedListing(admin, { tenantId: tenant, sellerId: seller })).id;
    // L1: a hold still in force. L2: a hold, then released (the hold is reversed; the release is in force). L3: removed, then the removal
    // overturned on appeal (the removal notice is reversed; the appeal's own notice is owed).
    const o1 = await order(l1, 'hold', 30);
    const o2 = await order(l2, 'hold', 120); const o2r = await order(l2, 'release', 60);
    const o3 = await order(l3, 'remove', 180);
    const appeal = (await admin.query(
      `INSERT INTO appeals (subject_ref, subject_action, appellant, status, sla_due_at, assigned_to, decision_reason, decided_at)
       VALUES ($1, 'listing_removed', $2, 'overturned', now() + interval '1 day', $3, 'The listing met the rules; the removal was a mistake.', now() - interval '90 minutes')
       RETURNING id`, [`listing:${l3}`, seller, decider])).rows[0].id as string;
    ids.inForce = await notice({ orderId: o1, recipient: seller });
    ids.noReporter = await notice({ orderId: o1, recipient: null, kind: 'reporter' });
    ids.heldThenReleased = await notice({ orderId: o2, recipient: seller });
    ids.release = await notice({ orderId: o2r, recipient: seller });
    ids.removedThenOverturned = await notice({ orderId: o3, recipient: seller });
    ids.appeal = await notice({ appealId: appeal, recipient: seller });

    const config = new AppConfig({ NODE_ENV: 'test', DATABASE_URL: APP_URL, JWT_ACCESS_SECRET: 'itest-secret-itest-secret', AUTH_HASH_PEPPER: 'itest-pepper-itest-pepper-32x!!', SHARD_COUNT: '1' });
    pools = new PgPoolProvider(config);
    const shards = new ShardRouter(config);
    const uow = new PgUnitOfWork(pools, shards);
    const replica = new PgReadReplicaProvider(pools, shards);
    const metrics = new PromMetrics();
    const spine = new NotificationService(uow, new PgOutboxWriter(), metrics, new NoopNotificationGateway(config), new NoopPushSender(false),
      new PushDeviceRepository(replica as any), new NotificationEventRepository(replica as any), new NotificationTemplateRepository(replica as any),
      new NotificationPreferenceRepository(replica as any), new QuietHoursRepository(replica as any), new NotificationRepository(replica as any),
      new FlagsService(pools, new InMemoryCacheService()), () => new Date('2026-09-30T06:30:00Z'));
    job = new ModerationNoticeDeliveryCadenceJob(metrics, spine);
  }, 60_000);
  afterAll(async () => { await pools?.onModuleDestroy(); await relay?.end(); await admin?.end(); });

  it('the pool is kv_relay, BYPASSRLS, not the owner', async () => {
    const r = (await relay.query(`SELECT current_user AS u, (SELECT rolbypassrls FROM pg_roles WHERE rolname = current_user) AS b, (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) AS s`)).rows[0];
    expect(r).toEqual({ u: 'kv_relay', b: true, s: false });
  });

  it('one tick as kv_relay: in force → delivered through the spine; reversed → refused with the reason, nothing sent; nobody → refused', async () => {
    await job.run(relay);

    for (const k of ['inForce', 'release', 'appeal']) {
      expect({ k, ...(await state(ids[k])) }).toEqual({ k, status: 'delivered', detail: null, attempts: 1, settled: true, notification_event_code: MODERATION_NOTICE_EVENT });
      expect(await sentFor(ids[k])).toBeGreaterThanOrEqual(1);
    }
    const held = await state(ids.heldThenReleased);
    expect(held).toMatchObject({ status: 'refused', attempts: 1, settled: true, notification_event_code: null });
    expect(held.detail).toBe('not sent: a later moderation order on the same listing superseded this decision before it was delivered');
    const removed = await state(ids.removedThenOverturned);
    expect(removed).toMatchObject({ status: 'refused', attempts: 1, settled: true, notification_event_code: null });
    expect(removed.detail).toBe('not sent: the removal was overturned on appeal before this notice was delivered');
    for (const k of ['heldThenReleased', 'removedThenOverturned']) expect(await sentFor(ids[k])).toBe(0);
    expect(await state(ids.noReporter)).toMatchObject({ status: 'refused', detail: 'the report has no reporter recorded (system-filed), so there is nobody to notify' });
  });

  it('a second tick delivers nothing twice and touches no settled row', async () => {
    const before = (await admin.query(`SELECT count(*)::int AS n FROM notifications WHERE user_id = $1 AND event_code = $2`, [seller, MODERATION_NOTICE_EVENT])).rows[0].n;
    await job.run(relay);
    const after = (await admin.query(`SELECT count(*)::int AS n FROM notifications WHERE user_id = $1 AND event_code = $2`, [seller, MODERATION_NOTICE_EVENT])).rows[0].n;
    expect(after).toBe(before);
    for (const k of Object.keys(ids)) expect((await state(ids[k])).attempts).toBe(1);
  });

  it('kv_relay holds exactly 0265\'s columns on the four tables — and exactly 0267\'s on subscription_plan_changes (M-1 resolved, dark)', async () => {
    const privs = (await admin.query(
      `SELECT c.relname || '.' || a.privilege_type || '(' || col.attname || ')' AS x
         FROM pg_class c JOIN pg_attribute col ON col.attrelid = c.oid AND col.attnum > 0 AND NOT col.attisdropped
         CROSS JOIN LATERAL aclexplode(col.attacl) a
        WHERE c.relname IN ('moderation_action_notices', 'listing_moderation_orders', 'appeals') AND a.grantee = 'kv_relay'::regrole
       UNION ALL
       SELECT c.relname || '.' || a.privilege_type || '(*)' FROM pg_class c CROSS JOIN LATERAL aclexplode(c.relacl) a
        WHERE c.relname IN ('moderation_action_notices', 'listing_moderation_orders', 'appeals') AND a.grantee = 'kv_relay'::regrole
       ORDER BY 1`)).rows.map((r) => r.x);
    expect(privs).toEqual([
      'appeals.SELECT(decided_at)', 'appeals.SELECT(deleted_at)', 'appeals.SELECT(status)', 'appeals.SELECT(subject_action)', 'appeals.SELECT(subject_ref)',
      'listing_moderation_orders.SELECT(action)', 'listing_moderation_orders.SELECT(created_at)', 'listing_moderation_orders.SELECT(id)', 'listing_moderation_orders.SELECT(listing_id)',
      ...['appeal_path', 'attempts', 'body', 'deleted_at', 'id', 'idempotency_key', 'language_code', 'notification_event_code', 'order_id', 'queued_at',
        'recipient_kind', 'recipient_user_id', 'report_id', 'settled_at', 'status', 'tenant_id'].map((c) => `moderation_action_notices.SELECT(${c})`),
      ...['attempts', 'detail', 'notification_event_code', 'settled_at', 'status', 'updated_at'].map((c) => `moderation_action_notices.UPDATE(${c})`),
    ]);
    // the body, the recipient and the origin stay unwritable by the executor; it can never insert or delete a notice
    await expect(relay.query(`UPDATE moderation_action_notices SET body = body WHERE id = $1`, [ids.inForce])).rejects.toMatchObject({ code: '42501' });
    await expect(relay.query(`DELETE FROM moderation_action_notices WHERE id = $1`, [ids.inForce])).rejects.toMatchObject({ code: '42501' });
    // FOLLOW-10b P-1 resolved M-1 with migration 0267 (the job stays dark behind plan_downgrade_apply, OFF): kv_relay now holds
    // exactly 0267's columns on subscription_plan_changes — four readable, only applied_at writable — and no table-level grant.
    const spc = (await admin.query(
      `SELECT c.relname || '.' || a.privilege_type || '(' || col.attname || ')' AS x
         FROM pg_class c JOIN pg_attribute col ON col.attrelid = c.oid AND col.attnum > 0 AND NOT col.attisdropped
         CROSS JOIN LATERAL aclexplode(col.attacl) a
        WHERE c.relname = 'subscription_plan_changes' AND a.grantee = 'kv_relay'::regrole
       UNION ALL
       SELECT c.relname || '.' || a.privilege_type || '(*)' FROM pg_class c CROSS JOIN LATERAL aclexplode(c.relacl) a
        WHERE c.relname = 'subscription_plan_changes' AND a.grantee = 'kv_relay'::regrole
       ORDER BY 1`)).rows.map((r) => r.x);
    expect(spc).toEqual([
      'subscription_plan_changes.SELECT(applied_at)', 'subscription_plan_changes.SELECT(direction)',
      'subscription_plan_changes.SELECT(subscription_id)', 'subscription_plan_changes.SELECT(tenant_id)',
      'subscription_plan_changes.UPDATE(applied_at)',
    ]);
  });
});
