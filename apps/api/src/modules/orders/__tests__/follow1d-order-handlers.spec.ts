// modules/orders/__tests__/follow1d-order-handlers.spec.ts · PC-56 FOLLOW-1d (D-4, F-11).
// The four order handlers used to ignore `OrderRepository.update()`'s boolean: on 0 rows (the version moved under them) the status was
// NOT written but the event WAS emitted, so every reader believed a transition that never happened (a dispute "paused" an order the
// quality-window job could still complete; a refund event left without the refund status). Now each throws OrderConcurrencyError —
// the relay tx rolls back, nothing is emitted, the event is retried — and a dispute on an order that cannot be paused is counted and
// raised as an ops notice instead of vanishing.
import { Order } from '../domain/order.entity';
import { OrderItem } from '../domain/order-item.entity';
import type { OrderStatus } from '../domain/order.state';
import { OrderConcurrencyError } from '../domain/orders.errors';
import { DisputeOpenedHandler } from '../events/handlers/dispute-opened.handler';
import { DisputeResolvedHandler } from '../events/handlers/dispute-resolved.handler';
import { ShipmentDeliveredHandler } from '../events/handlers/shipment-delivered.handler';
import { PaymentSucceededHandler } from '../events/handlers/payment-succeeded.handler';
import type { OutboxEvent } from '../../../core/outbox/event-envelope';

const T = '11111111-1111-4111-8111-111111111111';
const O = '22222222-2222-4222-8222-222222222222';
const D = '33333333-3333-4333-8333-333333333333';

function orderIn(status: OrderStatus): Order {
  const placed = Order.place({ id: O, tenantId: T, orderNo: 'KV-1', checkoutGroupId: null, buyerUserId: 'b1', sellerUserId: 's1',
    source: 'direct', currencyCode: 'INR',
    items: [OrderItem.of({ id: 'i', orderId: O, orderCreatedAt: new Date(), tenantId: T, listingId: 'l', productId: 'p',
      titleSnapshot: 'Wheat', quantity: 1, unitCode: 'quintal', unitPriceMinor: 50000n, gstRatePct: null, hsnCode: null, batchId: null })],
    deliveryMethodId: null, deliveryAddressId: null, requiresPayment: false });
  placed.pullEvents();
  return Order.rehydrate({ ...placed.toProps(), status });
}
function harness(status: OrderStatus, updateReturns: boolean) {
  const order = orderIn(status);
  const repo = { getForUpdate: jest.fn(async () => order), update: jest.fn(async () => updateReturns), tenantCountryTx: jest.fn(async () => 'IN') };
  const outbox = { write: jest.fn(async () => undefined) };
  const metrics = { inc: jest.fn(), observe: jest.fn() };
  const notices = { raise: jest.fn(async () => true) };
  const flags = { isEnabled: jest.fn(async () => true) };
  return { order, repo, outbox, metrics, notices, flags, tx: { query: jest.fn() } as any };
}
const ev = (eventType: string, payload: Record<string, unknown>): OutboxEvent =>
  ({ id: '1', tenantId: T, aggregateType: 'x', aggregateId: D, eventType, payload } as OutboxEvent);

describe('FOLLOW-1d · update() returned false → throw, and NOTHING is emitted', () => {
  it('dispute-opened', async () => {
    const h = harness('delivered', false);
    const handler = new DisputeOpenedHandler(h.repo as any, h.outbox as any, h.metrics as any, h.notices as any);
    await expect(handler.handle(ev('disputes.dispute_opened', { orderId: O, disputeId: D }), h.tx)).rejects.toBeInstanceOf(OrderConcurrencyError);
    expect(h.repo.update).toHaveBeenCalledTimes(1);
    expect(h.outbox.write).not.toHaveBeenCalled();
  });
  it('dispute-resolved (MONEY: no refund / completion event without its status)', async () => {
    for (const resolutionType of ['refund_full', 'refund_partial', 'rejected']) {
      const h = harness('disputed', false);
      const handler = new DisputeResolvedHandler(h.repo as any, h.outbox as any, h.flags as any, h.metrics as any);
      await expect(handler.handle(ev('disputes.dispute_resolved', { orderId: O, resolutionType, disputeId: D }), h.tx)).rejects.toBeInstanceOf(OrderConcurrencyError);
      expect(h.outbox.write).not.toHaveBeenCalled();
    }
  });
  it('shipment-delivered', async () => {
    const h = harness('out_for_delivery', false);
    const handler = new ShipmentDeliveredHandler(h.repo as any, h.outbox as any);
    await expect(handler.handle(ev('logistics.shipment_delivered', { orderId: O }), h.tx)).rejects.toBeInstanceOf(OrderConcurrencyError);
    expect(h.outbox.write).not.toHaveBeenCalled();
  });
  it('payment-succeeded', async () => {
    const h = harness('payment_pending', false);
    const handler = new PaymentSucceededHandler(h.repo as any, h.outbox as any);
    await expect(handler.handle(ev('payments.payment_succeeded', { referenceType: 'order', referenceId: O }), h.tx)).rejects.toBeInstanceOf(OrderConcurrencyError);
    expect(h.outbox.write).not.toHaveBeenCalled();
  });
});

describe('FOLLOW-1d · update() returned true → the event is emitted as before (control)', () => {
  it('each of the four writes its order event', async () => {
    const a = harness('delivered', true);
    await new DisputeOpenedHandler(a.repo as any, a.outbox as any, a.metrics as any, a.notices as any).handle(ev('disputes.dispute_opened', { orderId: O, disputeId: D }), a.tx);
    expect(a.outbox.write.mock.calls.map((c: any[]) => c[1].eventType)).toContain('orders.order_disputed');
    const b = harness('disputed', true);
    await new DisputeResolvedHandler(b.repo as any, b.outbox as any, b.flags as any, b.metrics as any).handle(ev('disputes.dispute_resolved', { orderId: O, resolutionType: 'refund_full' }), b.tx);
    expect(b.outbox.write.mock.calls.map((c: any[]) => c[1].eventType)).toContain('orders.order_refunded');
    const c = harness('out_for_delivery', true);
    await new ShipmentDeliveredHandler(c.repo as any, c.outbox as any).handle(ev('logistics.shipment_delivered', { orderId: O }), c.tx);
    expect(c.outbox.write).toHaveBeenCalled();
    const d = harness('payment_pending', true);
    await new PaymentSucceededHandler(d.repo as any, d.outbox as any).handle(ev('payments.payment_succeeded', { referenceType: 'order', referenceId: O }), d.tx);
    expect(d.outbox.write).toHaveBeenCalled();
  });
});

describe('FOLLOW-1d · a dispute on an order that cannot be paused is never silent', () => {
  it.each(['cancelled', 'refunded', 'partially_refunded', 'payment_pending', 'created'] as OrderStatus[])('%s → metric + one ops notice, no update, no event', async (status) => {
    const h = harness(status, true);
    const handler = new DisputeOpenedHandler(h.repo as any, h.outbox as any, h.metrics as any, h.notices as any);
    await handler.handle(ev('disputes.dispute_opened', { orderId: O, disputeId: D }), h.tx);
    expect(h.repo.update).not.toHaveBeenCalled();
    expect(h.outbox.write).not.toHaveBeenCalled();
    expect(h.metrics.inc).toHaveBeenCalledWith('orders.dispute_unpausable', { tenant: T, status });
    expect(h.notices.raise).toHaveBeenCalledTimes(1);
    expect(h.notices.raise).toHaveBeenCalledWith('order_dispute_unpausable', D,
      { eventCode: 'disputes.dispute_opened', tenantId: T, orderId: O, disputeId: D, orderStatus: status });
  });
  it('an order already disputed is the idempotent no-op it always was (no notice)', async () => {
    const h = harness('disputed', true);
    await new DisputeOpenedHandler(h.repo as any, h.outbox as any, h.metrics as any, h.notices as any).handle(ev('disputes.dispute_opened', { orderId: O, disputeId: D }), h.tx);
    expect(h.notices.raise).not.toHaveBeenCalled();
    expect(h.metrics.inc).not.toHaveBeenCalled();
    expect(h.repo.update).not.toHaveBeenCalled();
  });
});
