// modules/logistics/__tests__/logistics.integration.spec.ts
// REAL end-to-end proof of the order-fulfilment + proof-of-delivery path against a live Postgres,
// driven entirely through the OUTBOX RELAY (Law 4 — no synchronous cross-module calls):
//   1. an order is confirmed → the relay delivers orders.order_confirmed → OrderConfirmedHandler
//      (logistics) auto-creates ONE pending shipment (idempotent);
//   2. ops assign a rider → pickup → out_for_delivery: a delivery OTP is generated, its HASH and a SEALED copy are stored, and
//      logistics.delivery_otp_issued is emitted WITHOUT the code (PC-56 NOTIFY-1a);
//   3. (NOTIFY-1a · 1a-I1) the relay runs the logistics SMS handler: the CAPTURED SMS port receives `sendOtp` for the BUYER's phone with
//      purpose parcel_delivery; a WRONG OTP is rejected; the code the buyer was texted delivers the shipment, which emits
//      logistics.shipment_delivered → the relay → orders advances the order to 'delivered'. The code is never read from outbox_events;
//   4. ROW-LEVEL SECURITY: tenant B cannot see tenant A's shipment;
//   5. NOTIFY-1a · 1a-I2 (no code in the outbox; sealed copy live only while out), 1a-I3 (provider failure recorded + quarantined, the
//      buyer still reads the code in-app), 1a-I4 (only the buyer reads it), 1a-I5 (notify_sms OFF → nothing sent, suppressed), 1a-I6
//      (null after delivery; every read audited without the code).
// Schema/seeds come from the REAL db/migrations + db/seeds (test/integration-global-setup.js).
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { makeTenant, makeUser } from '../../../../test/helpers/fixtures';

import { AppConfig } from '../../../core/config/app-config';
import { PgPoolProvider } from '../../../core/database/pg-pool.provider';
import { ShardRouter } from '../../../core/sharding/shard-router';
import { PgUnitOfWork } from '../../../core/database/unit-of-work.pg';
import { PgReadReplicaProvider } from '../../../core/database/read-replica.pg';
import { PgOutboxWriter } from '../../../core/outbox/outbox.writer.pg';
import { PgIdempotencyService } from '../../../core/idempotency/idempotency.service.pg';
import { PromMetrics } from '../../../core/observability/metrics.prom';
import { AuditWriter } from '../../../core/audit/audit.writer';
import { OutboxDispatcher, OutboxHandlerRegistry } from '../../../core/outbox/outbox.dispatcher';
import { uuidv7 } from '../../../core/database/uuid.util';

import { OrderRepository } from '../../orders/repositories/order.repository';
import { OrderService } from '../../orders/services/order.service';
import { FlagsService } from '../../../core/feature-flags/flags.service';
import { InMemoryCacheService } from '../../../core/cache/cache.service.in-memory';
import { ShipmentDeliveredHandler } from '../../orders/events/handlers/shipment-delivered.handler';
import { ShipmentRepository } from '../repositories/shipment.repository';
import { LogisticsDeskRepository } from '../repositories/logistics-desk.repository';
import { VehicleRepository } from '../repositories/vehicle.repository';
import { ShipmentService } from '../services/shipment.service';
import { CodLedgerService } from '../services/cod-ledger.service';
import { PodReviewService } from '../services/pod-review.service';
import { CodLedgerRepository } from '../repositories/cod-ledger.repository';
import { PodReviewRepository } from '../repositories/pod-review.repository';
import { OrderConfirmedHandler } from '../events/handlers/order-confirmed.handler';
import { InvalidDeliveryOtpError } from '../domain/logistics.errors';
import { quarantinePendingOutbox } from '../../../../test/helpers/outbox';
// PC-56 NOTIFY-1a
import { SmsSender, SmsOtpContext } from '../../../core/auth/otp.service';
import { TranslationService } from '../../../core/i18n/translation.service';
import { resolveKek } from '../../../core/secrets/secret-envelope';
import { UserRepository } from '../../identity/repositories/user.repository';
import { UserService } from '../../identity/services/user.service';
import { DeliveryCodeSmsHandler } from '../events/handlers/shipment-code-sms.handler';
import { ShipmentForbiddenError } from '../domain/logistics.errors';
import { OrderNotFoundError } from '../../orders/domain/orders.errors';

/** The SMS PORT, captured: what the handler would hand MSG91. `fail` makes the provider throw (1a-I3). */
class CapturingSms extends SmsSender {
  readonly otps: Array<{ phone: string; ctx: SmsOtpContext }> = [];
  fail = false;
  async send(): Promise<void> { throw new Error('raw-text SMS is not used on this path'); }
  async sendOtp(phone: string, ctx: SmsOtpContext): Promise<void> {
    if (this.fail) throw new Error('msg91 otp send failed (502): provider down');
    this.otps.push({ phone, ctx });
  }
}

const APP_URL = process.env.DATABASE_URL;
const ADMIN_URL = process.env.DATABASE_ADMIN_URL;
const run = APP_URL ? describe : describe.skip;

run('logistics slice (integration, real Postgres + RLS + outbox relay)', () => {
  let pools: PgPoolProvider;
  let admin: Pool;
  let inspect: Pool;
  let shipments: ShipmentService;
  let dispatcher: OutboxDispatcher;
  let isSuperuser = false;
  const sms = new CapturingSms();
  const stranger = randomUUID();       // a member of tenant A who is not a party to the order
  const outsider = randomUUID();       // a user of tenant B
  let buyerPhone = '';
  let sellerPhone = '';
  let flagBackup: { is_enabled: boolean; rollout_pct: number; rules: unknown } | null = null;
  /** notify_sms for tenant A only (allow-list), restored in afterAll. */
  const setNotifySms = async (on: boolean) => {
    await admin.query(`UPDATE feature_flags SET is_enabled = $1, rollout_pct = 0, rules = $2::jsonb WHERE key = 'notify_sms'`,
      [on, JSON.stringify(on ? { tenant_ids: [tenantA] } : {})]);
  };

  const tenantA = randomUUID();
  const tenantB = randomUUID();
  const buyer = randomUUID();
  const seller = randomUUID();
  const rider = randomUUID();
  const orderId = uuidv7();
  let shipmentId = '';
  const manager = () => ({ userId: randomUUID(), canManage: true });

  beforeAll(async () => {
    admin = new Pool({ connectionString: ADMIN_URL ?? APP_URL });
    await makeTenant(admin, tenantA, 'A'); await makeTenant(admin, tenantB, 'B');
    await makeUser(admin, buyer); await makeUser(admin, seller); await makeUser(admin, rider);
    await makeUser(admin, stranger); await makeUser(admin, outsider);
    buyerPhone = (await admin.query(`SELECT phone FROM users WHERE id=$1`, [buyer])).rows[0].phone;
    sellerPhone = (await admin.query(`SELECT phone FROM users WHERE id=$1`, [seller])).rows[0].phone;
    flagBackup = (await admin.query(`SELECT is_enabled, rollout_pct, rules FROM feature_flags WHERE key='notify_sms'`)).rows[0] ?? null;
    expect(flagBackup).not.toBeNull();        // 0251 seeds it
    expect(flagBackup!.is_enabled).toBe(false); // …OFF (Law 10)
    await setNotifySms(true);
    // a confirmed order (minimal header — the handlers only need the id/status).
    // PC-56 TEST-1: created_at = uuid_v7_time(id), as the product writes it (millisecond precision). It was now(), which carries
    // MICROseconds: OrderRepository.update matches `created_at = $3` with the JS Date it read back (milliseconds), so the carrier-
    // delivery handler's UPDATE hit 0 rows and returned silently — the order stayed `confirmed`.
    await admin.query(
      `INSERT INTO orders (id, tenant_id, order_no, buyer_user_id, seller_user_id, source, currency_code, subtotal_minor, total_minor, status, version, created_at)
       VALUES ($1,$2,$3,$4,$5,'direct','INR',100000,100000,'confirmed',1, uuid_v7_time($1))`,
      [orderId, tenantA, `KV-${orderId.slice(0, 8)}`, buyer, seller]);

    const config = new AppConfig({ NODE_ENV: 'test', DATABASE_URL: APP_URL, JWT_ACCESS_SECRET: 'itest-secret-itest-secret', AUTH_HASH_PEPPER: 'itest-pepper-itest-pepper-32x!!', SHARD_COUNT: '1' });
    pools = new PgPoolProvider(config);
    const shards = new ShardRouter(config);
    const uow = new PgUnitOfWork(pools, shards);
    const replica = new PgReadReplicaProvider(pools, shards);
    const outbox = new PgOutboxWriter();
    const idem = new PgIdempotencyService(pools);
    const metrics = new PromMetrics();
    const audit = new AuditWriter(pools);
    const shipRepo = new ShipmentRepository(replica as any);
    // PC-56 TENANT-5a. The money gate reads the ORDER through the orders module's public service (never its
    // repositories — module blueprint), and the pickup-OTP feature is flag-gated per tenant. Both are wired
    // REAL here, against the same Postgres: the gate this wave added is only worth anything if it holds on a
    // live order row, and `logistics_pickup_otp` is seeded OFF by 0151, so an unseeded/off flag reproduces
    // the pre-wave behaviour exactly.
    const orderRepo = new OrderRepository(replica as any);
    const orders = new OrderService(uow, outbox, metrics, audit, orderRepo);
    const flags = new FlagsService(pools, new InMemoryCacheService());
    shipments = new ShipmentService(uow, orders, flags, outbox, idem, metrics, audit, config, shipRepo,
      new VehicleRepository(replica as any),
      // PC-56 TENANT-5d · the REAL vocabulary read, against the real database: a coded failure reason is validated
      // against `shipment_failure_reason` (Law 6, tenant-extendable), so this integration run proves the seed too.
      new LogisticsDeskRepository(replica as any),
      // PC-56 TENANT-SW-a · COD ledger + POD review, wired REAL against the seeded flags (cod_ledger / pod_review are OFF by default):
      // with both off, delivery behaves exactly as before this wave — the deps those paths would reach are therefore never touched here
      // (the ON paths are proven end to end in payments/__tests__/tenant-swa-commission-zones-cod-pod.integration.spec.ts).
      new CodLedgerService(uow, idem, null as never, flags, audit, new CodLedgerRepository(replica as any), null as never, orders),
      new PodReviewService(uow, idem, flags, audit, new PodReviewRepository(replica as any), null as never, null as never, orders));

    const registry = new OutboxHandlerRegistry();
    registry.register(new OrderConfirmedHandler(shipRepo, outbox, metrics, uow));                  // orders.order_confirmed → shipment (kv_app UoW, HOTFIX-2)
    registry.register(new ShipmentDeliveredHandler(new OrderRepository(replica as any), outbox));  // logistics.shipment_delivered → order delivered
    // PC-56 NOTIFY-1a · the delivery code to the BUYER: the REAL handler, orders' and identity's REAL public services, the captured port. The
    // flag is read fresh on every call (no cache) so a test can turn notify_sms off between events.
    const freshFlags = { isEnabled: (k: string, c?: { tenantId?: string }) => new FlagsService(pools, new InMemoryCacheService()).isEnabled(k, c) };
    const users = new UserService(null as never, null as never, null as never, new UserRepository(replica as any), null as never);
    registry.register(new DeliveryCodeSmsHandler(uow, shipRepo, orders, users, sms, freshFlags, new TranslationService(), resolveKek('', false), metrics));
    dispatcher = new OutboxDispatcher(admin, registry, metrics);
    await quarantinePendingOutbox(admin);   // PC-56 TEST-1: relay only this suite's events (test/helpers/outbox.ts)

    inspect = new Pool({ connectionString: APP_URL });
    isSuperuser = (await inspect.query(`SELECT rolsuper FROM pg_roles WHERE rolname=current_user`)).rows[0]?.rolsuper === true;
  }, 30000);

  afterAll(async () => {
    if (flagBackup) await admin?.query(`UPDATE feature_flags SET is_enabled=$1, rollout_pct=$2, rules=$3::jsonb WHERE key='notify_sms'`,
      [flagBackup.is_enabled, flagBackup.rollout_pct, JSON.stringify(flagBackup.rules ?? {})]).catch(() => undefined);
    await pools?.onModuleDestroy(); await inspect?.end(); await admin?.end();
  });

  it('order confirmed → relay auto-creates one pending shipment (idempotent)', async () => {
    // seed the order_confirmed event as orders would
    await admin.query(`INSERT INTO outbox_events (tenant_id, aggregate_type, aggregate_id, event_type, payload) VALUES ($1,'order',$2,'orders.order_confirmed',$3::jsonb)`,
      [tenantA, orderId, JSON.stringify({ v: 1, orderId })]);
    await dispatcher.relayBatch();
    const rows = await admin.query(`SELECT id, status FROM shipments WHERE tenant_id=$1 AND order_id=$2`, [tenantA, orderId]);
    expect(rows.rowCount).toBe(1);
    expect(rows.rows[0].status).toBe('pending');
    shipmentId = rows.rows[0].id;

    // re-deliver the same event → no duplicate shipment
    await admin.query(`INSERT INTO outbox_events (tenant_id, aggregate_type, aggregate_id, event_type, payload) VALUES ($1,'order',$2,'orders.order_confirmed',$3::jsonb)`,
      [tenantA, orderId, JSON.stringify({ v: 1, orderId })]);
    await dispatcher.relayBatch();
    const again = await admin.query(`SELECT count(*)::int c FROM shipments WHERE tenant_id=$1 AND order_id=$2`, [tenantA, orderId]);
    expect(again.rows[0].c).toBe(1);
  });

  it('assign → pickup → out_for_delivery issues a hashed OTP and a SEALED copy (NOTIFY-1a: never the raw code)', async () => {
    await shipments.assign(tenantA, manager(), shipmentId, { riderUserId: rider }, null);
    await shipments.markPickedUp(tenantA, { userId: rider, canManage: false }, shipmentId, null, null);
    await shipments.markOutForDelivery(tenantA, { userId: rider, canManage: false }, shipmentId, null);

    const ship = await admin.query(`SELECT status, delivery_otp_hash FROM shipments WHERE id=$1`, [shipmentId]);
    expect(ship.rows[0].status).toBe('out_for_delivery');
    expect(ship.rows[0].delivery_otp_hash).toMatch(/^[0-9a-f]{64}$/);   // stored hashed, never plaintext
  });

  it('1a-I2 · the issue event carries NO code; the sealed copy is live (non-NULL) while out for delivery', async () => {
    const ev = await admin.query(`SELECT payload FROM outbox_events WHERE aggregate_id=$1 AND event_type='logistics.delivery_otp_issued'`, [shipmentId]);
    expect(ev.rowCount).toBe(1);
    expect(ev.rows[0].payload).toEqual({ v: 2, shipmentId, orderId });
    expect(ev.rows[0].payload).not.toHaveProperty('otp');
    const s = await admin.query(`SELECT delivery_otp_sealed FROM shipments WHERE id=$1`, [shipmentId]);
    expect(s.rows[0].delivery_otp_sealed).toMatch(/^v2\./);              // a secret-envelope token, not six digits
    expect(s.rows[0].delivery_otp_sealed).not.toMatch(/^\d{6}$/);
  });

  it('1a-I4 · only the BUYER reads the code: a co-member and another tenant get 404, the seller and the rider are refused', async () => {
    await expect(shipments.deliveryCodeForBuyer(tenantA, stranger, orderId, null)).rejects.toMatchObject({ httpStatus: 404 });
    await expect(shipments.deliveryCodeForBuyer(tenantA, stranger, orderId, null)).rejects.toBeInstanceOf(OrderNotFoundError);
    await expect(shipments.deliveryCodeForBuyer(tenantB, outsider, orderId, null)).rejects.toMatchObject({ httpStatus: 404 });
    await expect(shipments.deliveryCodeForBuyer(tenantB, buyer, orderId, null)).rejects.toMatchObject({ httpStatus: 404 });   // the right person, the wrong tenant
    await expect(shipments.deliveryCodeForBuyer(tenantA, seller, orderId, null)).rejects.toBeInstanceOf(ShipmentForbiddenError);
    await expect(shipments.deliveryCodeForBuyer(tenantA, seller, orderId, null)).rejects.toMatchObject({ httpStatus: 403 });
    const riderErr = await shipments.deliveryCodeForBuyer(tenantA, rider, orderId, null).then(() => null, (e) => e);
    expect([403, 404]).toContain(riderErr.httpStatus);
    // and none of those refusals was recorded as a read
    expect((await admin.query(`SELECT count(*)::int n FROM audit_log WHERE action='shipment.delivery_code_read' AND entity_id=$1`, [shipmentId])).rows[0].n).toBe(0);
  });

  it('1a-I1 · relay → the BUYER is texted the code (purpose parcel_delivery); wrong OTP rejected; that code delivers → relay → order delivered', async () => {
    // PC-56 NOTIFY-1a: the code is taken from the CAPTURED SMS PORT — what the buyer's phone received — never from outbox_events.
    await dispatcher.relayBatch();   // relays logistics.delivery_otp_issued → DeliveryCodeSmsHandler
    expect(sms.otps).toHaveLength(1);
    expect(sms.otps[0].phone).toBe(buyerPhone);
    expect(sms.otps[0].phone).not.toBe(sellerPhone);
    expect(sms.otps[0].ctx.purpose).toBe('parcel_delivery');
    const otp = sms.otps[0].ctx.code;
    expect(otp).toMatch(/^\d{6}$/);
    const sent = await admin.query(`SELECT outcome, reason, recipient_role, code_kind FROM shipment_code_sends WHERE shipment_id=$1`, [shipmentId]);
    expect(sent.rows).toEqual([{ outcome: 'sent', reason: null, recipient_role: 'buyer', code_kind: 'delivery' }]);
    // the buyer's own order page shows the SAME code while the shipment is out (founder D-4)
    const page = await shipments.deliveryCodeForBuyer(tenantA, buyer, orderId, '10.0.0.9');
    expect(page).toMatchObject({ deliveryCode: otp, state: 'out_for_delivery' });

    await expect(shipments.markDelivered(tenantA, { userId: rider, canManage: false }, shipmentId, { otp: otp === '000000' ? '111111' : '000000' }, null)).rejects.toBeInstanceOf(InvalidDeliveryOtpError);

    await shipments.markDelivered(tenantA, { userId: rider, canManage: false }, shipmentId, { otp }, null);
    const ship = await admin.query(`SELECT status, delivered_at FROM shipments WHERE id=$1`, [shipmentId]);
    expect(ship.rows[0].status).toBe('delivered');
    expect(ship.rows[0].delivered_at).not.toBeNull();

    await dispatcher.relayBatch();   // relays logistics.shipment_delivered → orders
    const ord = await admin.query(`SELECT status FROM orders WHERE id=$1`, [orderId]);
    expect(ord.rows[0].status).toBe('delivered');
  });

  it('1a-I2/I6 · after delivery the sealed copy is NULL and the buyer\'s read returns null; every read is audited, never with the code', async () => {
    const s = await admin.query(`SELECT status, delivery_otp_sealed FROM shipments WHERE id=$1`, [shipmentId]);
    expect(s.rows[0]).toEqual({ status: 'delivered', delivery_otp_sealed: null });
    const after = await shipments.deliveryCodeForBuyer(tenantA, buyer, orderId, null);
    expect(after).toMatchObject({ deliveryCode: null, state: 'not_out_for_delivery' });
    expect(typeof after.computedAt).toBe('string');
    const audits = await admin.query(`SELECT new_value FROM audit_log WHERE action='shipment.delivery_code_read' AND entity_id=$1 ORDER BY created_at`, [shipmentId]);
    expect(audits.rows.map((r) => r.new_value.codeShown)).toEqual([true, false]);
    const code = sms.otps[0].ctx.code;
    for (const r of audits.rows) expect(JSON.stringify(r)).not.toContain(code);
  });

  it('RLS: tenant B cannot see tenant A\'s shipment', async () => {
    const countAs = async (t: string) => {
      const c = await inspect.connect();
      try { await c.query('BEGIN'); await c.query(`SELECT set_config('app.tenant_id',$1,true)`, [t]);
        const r = await c.query(`SELECT count(*)::int n FROM shipments WHERE id=$1`, [shipmentId]); await c.query('COMMIT'); return r.rows[0].n as number;
      } finally { c.release(); }
    };
    if (isSuperuser) { console.warn('[logistics] superuser bypasses RLS; use kv_app for the strict check'); expect(await countAs(tenantA)).toBe(1); return; }
    expect(await countAs(tenantA)).toBe(1);
    expect(await countAs(tenantB)).toBe(0);
  });
  // ── NOTIFY-1a · two more orders of the same buyer, each driven to out-for-delivery ──
  const dispatchAnother = async (): Promise<{ order: string; ship: string }> => {
    const order = uuidv7();
    await admin.query(
      `INSERT INTO orders (id, tenant_id, order_no, buyer_user_id, seller_user_id, source, currency_code, subtotal_minor, total_minor, status, version, created_at)
       VALUES ($1,$2,$3,$4,$5,'direct','INR',100000,100000,'confirmed',1, uuid_v7_time($1))`, [order, tenantA, `KV-${order.slice(0, 8)}`, buyer, seller]);
    await admin.query(`INSERT INTO outbox_events (tenant_id, aggregate_type, aggregate_id, event_type, payload) VALUES ($1,'order',$2,'orders.order_confirmed',$3::jsonb)`,
      [tenantA, order, JSON.stringify({ v: 1, orderId: order })]);
    await dispatcher.relayBatch();
    const ship = (await admin.query(`SELECT id FROM shipments WHERE tenant_id=$1 AND order_id=$2`, [tenantA, order])).rows[0].id as string;
    await shipments.assign(tenantA, manager(), ship, { riderUserId: rider }, null);
    await shipments.markPickedUp(tenantA, { userId: rider, canManage: false }, ship, null, null);
    await shipments.markOutForDelivery(tenantA, { userId: rider, canManage: false }, ship, null);
    return { order, ship };
  };

  it('1a-I3 · the provider throws → the attempt is recorded failed and the event quarantined (no silent success); the buyer still reads the code in-app', async () => {
    const { order, ship } = await dispatchAnother();
    const before = sms.otps.length;
    sms.fail = true;
    try { await dispatcher.relayBatch(); } finally { sms.fail = false; }
    expect(sms.otps.length).toBe(before);
    const ev = await admin.query(`SELECT status FROM outbox_events WHERE aggregate_id=$1 AND event_type='logistics.delivery_otp_issued'`, [ship]);
    expect(ev.rows[0].status).toBe('failed');
    const rows = await admin.query(`SELECT outcome, reason FROM shipment_code_sends WHERE shipment_id=$1`, [ship]);
    expect(rows.rows).toEqual([{ outcome: 'failed', reason: 'provider_error' }]);
    const page = await shipments.deliveryCodeForBuyer(tenantA, buyer, order, null);
    expect(page.state).toBe('out_for_delivery');
    expect(page.deliveryCode).toMatch(/^\d{6}$/);
    // and that code still proves the delivery: the switch-free path never blocks a handover
    await shipments.markDelivered(tenantA, { userId: rider, canManage: false }, ship, { otp: page.deliveryCode! }, null);
    expect((await admin.query(`SELECT status, delivery_otp_sealed FROM shipments WHERE id=$1`, [ship])).rows[0]).toEqual({ status: 'delivered', delivery_otp_sealed: null });
  });

  it('1a-I5 · notify_sms OFF → nothing reaches the SMS port, the attempt is recorded suppressed · channel_off, and the buyer still reads the code', async () => {
    await setNotifySms(false);
    try {
      const { order, ship } = await dispatchAnother();
      const before = sms.otps.length;
      await dispatcher.relayBatch();
      expect(sms.otps.length).toBe(before);
      const ev = await admin.query(`SELECT status FROM outbox_events WHERE aggregate_id=$1 AND event_type='logistics.delivery_otp_issued'`, [ship]);
      expect(ev.rows[0].status).toBe('published');
      const rows = await admin.query(`SELECT outcome, reason FROM shipment_code_sends WHERE shipment_id=$1`, [ship]);
      expect(rows.rows).toEqual([{ outcome: 'suppressed', reason: 'channel_off' }]);
      const page = await shipments.deliveryCodeForBuyer(tenantA, buyer, order, null);
      expect(page.deliveryCode).toMatch(/^\d{6}$/);
    } finally { await setNotifySms(true); }
  });
});
