// modules/orders/__tests__/follow1d-order-handlers.integration.spec.ts · PC-56 FOLLOW-1d (D-4, F-11) against a live Postgres, through
// the REAL relay (OutboxDispatcher.relayById: claim → tenant context → handler → publish, or roll back → `failed` for the requeue).
//   A · a 0-row update is produced the way it really happened (TEST-1 found it): an order whose created_at carries microseconds a JS
//       Date cannot round-trip, so OrderRepository.update's `WHERE created_at=$3` matches nothing. Before FOLLOW-1d the handler emitted
//       `orders.order_disputed` anyway and the order stayed `delivered`. Now: the event is `failed` (retried), NOTHING is emitted.
//   B · a dispute opened on a CANCELLED order: published, the order untouched, ONE `order_dispute_unpausable` platform notice written
//       by kv_app under 0259 — and a redelivery does not write a second.
//   C · control: a normal delivered order is paused (`disputed`) and `orders.order_disputed` is emitted once.
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { makeTenant, makeUser } from '../../../../test/helpers/fixtures';
import { quarantinePendingOutbox } from '../../../../test/helpers/outbox';
import { AppConfig } from '../../../core/config/app-config';
import { PgPoolProvider } from '../../../core/database/pg-pool.provider';
import { ShardRouter } from '../../../core/sharding/shard-router';
import { PgUnitOfWork } from '../../../core/database/unit-of-work.pg';
import { PgReadReplicaProvider } from '../../../core/database/read-replica.pg';
import { PgOutboxWriter } from '../../../core/outbox/outbox.writer.pg';
import { PromMetrics } from '../../../core/observability/metrics.prom';
import { OutboxDispatcher, OutboxHandlerRegistry } from '../../../core/outbox/outbox.dispatcher';
import { PlatformOpsNotices } from '../../../core/notify/ops-notice';
import { derivedRef } from '../../../core/notify/sms-budget';
import { uuidv7 } from '../../../core/database/uuid.util';
import { OrderRepository } from '../repositories/order.repository';
import { OrderConcurrencyError } from '../domain/orders.errors';
import { DisputeOpenedHandler } from '../events/handlers/dispute-opened.handler';

const APP_URL = process.env.DATABASE_URL;
const ADMIN_URL = process.env.DATABASE_ADMIN_URL;
const run = APP_URL ? describe : describe.skip;

run('FOLLOW-1d · order handlers through the real relay (0-row update → retried, nothing emitted; unpausable dispute → ops notice)', () => {
  let admin: Pool; let pools: PgPoolProvider; let dispatcher: OutboxDispatcher;
  const tenant = randomUUID(); const buyer = randomUUID(); const seller = randomUUID();
  const raced = uuidv7(); const cancelled = uuidv7(); const normal = uuidv7();
  const disputeRaced = randomUUID(); const disputeCancelled = randomUUID(); const disputeNormal = randomUUID();
  const events: string[] = [];

  const order = (id: string, status: string, createdAtSql: string) => admin.query(
    `INSERT INTO orders (id, tenant_id, order_no, buyer_user_id, seller_user_id, source, currency_code, subtotal_minor, total_minor, status, version, created_at)
     VALUES ($1,$2,$3,$4,$5,'direct','INR',100000,100000,$6,1, ${createdAtSql})`, [id, tenant, `KV-F1D-${id.slice(-12)}`, buyer, seller, status]);
  const emit = async (orderId: string, disputeId: string) => {
    const r = await admin.query(
      `INSERT INTO outbox_events (tenant_id, aggregate_type, aggregate_id, event_type, payload) VALUES ($1,'dispute',$2,'disputes.dispute_opened',$3::jsonb) RETURNING id`,
      [tenant, disputeId, JSON.stringify({ v: 1, orderId, disputeId })]);
    events.push(String(r.rows[0].id));
    return String(r.rows[0].id);
  };
  const statusOf = async (id: string) => (await admin.query(`SELECT status FROM orders WHERE id=$1`, [id])).rows[0].status;
  const disputedEvents = async (id: string) => (await admin.query(`SELECT count(*)::int AS c FROM outbox_events WHERE aggregate_id=$1 AND event_type='orders.order_disputed'`, [id])).rows[0].c;

  beforeAll(async () => {
    admin = new Pool({ connectionString: ADMIN_URL ?? APP_URL });
    await makeTenant(admin, tenant, 'F1D'); await makeUser(admin, buyer); await makeUser(admin, seller);
    // A: microseconds a JS Date drops (….123457) → the optimistic UPDATE matches 0 rows, the real-world race shape.
    await order(raced, 'delivered', `date_trunc('second', uuid_v7_time($1)) + interval '123457 microseconds'`);
    await order(cancelled, 'cancelled', 'uuid_v7_time($1)');
    await order(normal, 'delivered', 'uuid_v7_time($1)');

    const config = new AppConfig({ NODE_ENV: 'test', DATABASE_URL: APP_URL, JWT_ACCESS_SECRET: 'itest-secret-itest-secret', AUTH_HASH_PEPPER: 'itest-pepper-itest-pepper-32x!!', SHARD_COUNT: '1' });
    pools = new PgPoolProvider(config);
    const shards = new ShardRouter(config);
    const uow = new PgUnitOfWork(pools, shards);
    const replica = new PgReadReplicaProvider(pools, shards);
    const metrics = new PromMetrics();
    const registry = new OutboxHandlerRegistry();
    registry.register(new DisputeOpenedHandler(new OrderRepository(replica as any), new PgOutboxWriter(), metrics, new PlatformOpsNotices(uow)));
    dispatcher = new OutboxDispatcher(admin, registry, metrics);
    await quarantinePendingOutbox(admin);
  }, 30000);

  afterAll(async () => {
    if (admin) {
      if (events.length) await admin.query(`UPDATE outbox_events SET status='published', published_at=now() WHERE id = ANY($1::bigint[]) AND status <> 'published'`, [events]).catch(() => undefined);
      await admin.end();
    }
    await pools?.onModuleDestroy();
  });

  it('A · update() matched 0 rows → OrderConcurrencyError, the event is `failed` for the requeue, orders.order_disputed is NOT emitted', async () => {
    const id = await emit(raced, disputeRaced);
    const quiet = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const out = await dispatcher.relayById(id);
    quiet.mockRestore();
    expect(out.status).toBe('failed');
    expect((out as { error?: unknown }).error).toBeInstanceOf(OrderConcurrencyError);
    expect((await admin.query(`SELECT status FROM outbox_events WHERE id=$1`, [id])).rows[0].status).toBe('failed');
    expect(await disputedEvents(raced)).toBe(0);
    expect(await statusOf(raced)).toBe('delivered');
    const ev = await admin.query(`SELECT count(*)::int AS c FROM order_events WHERE order_id=$1`, [raced]);
    expect(ev.rows[0].c).toBe(0);
  });

  it('B · a dispute on a CANCELLED order → published, order untouched, ONE order_dispute_unpausable notice (redelivery adds none)', async () => {
    const first = await dispatcher.relayById(await emit(cancelled, disputeCancelled));
    expect(first.status).toBe('published');
    const again = await dispatcher.relayById(await emit(cancelled, disputeCancelled));
    expect(again.status).toBe('published');
    expect(await statusOf(cancelled)).toBe('cancelled');
    expect(await disputedEvents(cancelled)).toBe(0);
    const n = await admin.query(`SELECT tenant_id, kind, summary FROM platform_ops_notices WHERE kind='order_dispute_unpausable' AND ref_id=$1::uuid`,
      [derivedRef(`order_dispute_unpausable:${disputeCancelled}`)]);
    expect(n.rows).toHaveLength(1);
    expect(n.rows[0].tenant_id).toBeNull();
    expect(n.rows[0].summary).toEqual({ eventCode: 'disputes.dispute_opened', tenantId: tenant, orderId: cancelled, disputeId: disputeCancelled, orderStatus: 'cancelled' });
  });

  it('C · control: a normal delivered order is paused and orders.order_disputed is emitted once', async () => {
    const out = await dispatcher.relayById(await emit(normal, disputeNormal));
    expect(out.status).toBe('published');
    expect(await statusOf(normal)).toBe('disputed');
    expect(await disputedEvents(normal)).toBe(1);
  });
});
