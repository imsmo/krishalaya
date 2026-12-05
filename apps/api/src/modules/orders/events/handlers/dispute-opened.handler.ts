// modules/orders/events/handlers/dispute-opened.handler.ts
// Consumes disputes.dispute_opened (delivered by the outbox relay). Moves the order to 'disputed' so
// it is PAUSED — the auto-complete/quality-window job won't complete it (and settlement won't release)
// while a dispute is open. Runs INSIDE the relay tx. IDEMPOTENT: skips if the order is already 'disputed'.
//
// PC-56 FOLLOW-1d (D-4, F-11):
//   • `repo.update()` returning false (0 rows: the version moved under us) now THROWS OrderConcurrencyError, so the relay tx rolls
//     back, `orders.order_disputed` is NOT emitted for an order that was not paused, and the relay retries the event. It used to
//     ignore the boolean and emit anyway — every reader believed the order paused while the quality-window job could complete it.
//   • an order that can NO LONGER move to 'disputed' (created / payment_pending / refunded / partially_refunded / cancelled) is not
//     dropped silently any more: `orders.dispute_unpausable` is counted and an `order_dispute_unpausable` platform ops notice is
//     raised (core/notify/ops-notice.ts, 0259) — once per dispute (idempotent on the dispute id).
import { Inject, Injectable, Logger } from '@nestjs/common';
import { OUTBOX_WRITER, OutboxWriter } from '../../../../core/outbox/outbox.writer';
import { OutboxEvent, OutboxHandler } from '../../../../core/outbox/event-envelope';
import { TxContext } from '../../../../core/database/unit-of-work';
import { OrderRepository } from '../../repositories/order.repository';
import { canTransition } from '../../domain/order.state';
import { OrderConcurrencyError } from '../../domain/orders.errors';
import { METRICS, Metrics } from '../../../../core/observability/metrics';
import { OPS_NOTICES, OpsNoticeSink } from '../../../../core/notify/ops-notice';

@Injectable()
export class DisputeOpenedHandler implements OutboxHandler {
  readonly eventType = 'disputes.dispute_opened';
  private readonly log = new Logger(DisputeOpenedHandler.name);
  constructor(
    private readonly repo: OrderRepository,
    @Inject(OUTBOX_WRITER) private readonly outbox: OutboxWriter,
    @Inject(METRICS) private readonly metrics: Metrics,
    @Inject(OPS_NOTICES) private readonly notices: OpsNoticeSink,
  ) {}

  async handle(event: OutboxEvent, tx: TxContext): Promise<void> {
    const tenantId = event.tenantId;
    const orderId = event.payload.orderId as string | undefined;
    if (!tenantId || !orderId) return;
    const order = await this.repo.getForUpdate(tx, tenantId, orderId);
    if (!order) return;
    if (order.status === 'disputed') return;                   // idempotent: already paused
    if (!canTransition(order.status, 'disputed')) {
      // A dispute is open on an order that cannot be paused. Never silent: a metric, a log line and one ops notice per dispute.
      const disputeId = String(event.payload.disputeId ?? event.aggregateId ?? '');
      this.metrics.inc('orders.dispute_unpausable', { tenant: tenantId, status: order.status });
      this.log.warn(`dispute ${disputeId} opened on order ${orderId} in status ${order.status}, which cannot be paused — ops notice raised`);
      await this.notices.raise('order_dispute_unpausable', disputeId || orderId, {
        eventCode: event.eventType, tenantId, orderId, ...(disputeId ? { disputeId } : {}), orderStatus: order.status,
      });
      return;
    }
    const from = order.status;
    order.dispute('system');
    if (!(await this.repo.update(tx, order, from))) throw new OrderConcurrencyError(orderId);   // nothing emitted; the relay retries
    for (const e of order.pullEvents()) await this.outbox.write(tx, { tenantId, aggregateType: 'order', aggregateId: orderId, eventType: e.type, payload: { v: 1, ...e.payload } });
  }
}
