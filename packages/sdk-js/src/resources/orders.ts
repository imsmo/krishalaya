// @krishalaya/sdk-js · orders resource (module 5). Read the buyer/seller timeline (keyset/cursor — never offset)
// and one order's detail; drive the lifecycle (confirm → packed → ready → delivered → completed, plus cancel /
// dispute). Ownership + the legal state transition are enforced SERVER-SIDE (the entity state machine + RLS) — the
// client only reflects what's allowed. Lifecycle POSTs carry an Idempotency-Key (Law 3): a retried "confirm" from a
// flaky network can't double-apply. Money is bigint minor-unit strings (Law 2).
import { HttpClient } from '../http';
import { CheckoutGroupDetail, OrderListItem, OrderDetail, WalletPaymentResult, OrderTracking, OrderDeliveryCode, OrderBuyerSummary, Page, OrderViewCounts, ConsoleOrderRow, OrderTimelineEvent, OrderMoneyBox, OrderGroup, OrderGroupCounts } from '../types';

export type OrderRole = 'buyer' | 'seller';

export class OrdersResource {
  constructor(private readonly http: HttpClient) {}

  /** The caller's orders as buyer or seller, optionally filtered by status — or (PC-56 STORE-3a · B1) by the buyer's tab `group`
   *  (all / active / attention / completed / cancelled; never both — the API refuses status + group). Keyset-paged. */
  async list(params: { role: OrderRole; status?: string; group?: OrderGroup; cursor?: string; limit?: number }, signal?: AbortSignal): Promise<Page<OrderListItem>> {
    const r = await this.http.request<OrderListItem[]>('GET', 'orders', {
      query: { role: params.role, status: params.status, group: params.group, cursor: params.cursor, limit: params.limit ?? 20 }, signal,
    });
    return { items: r.data, nextCursor: (r.meta?.nextCursor as string | null) ?? null };
  }
  /** PC-56 STORE-3a · B1 (founder D4) — the caller's five tabs as BUYER, each `{ count, capped }` (bounded server-side; never tenant-wide). */
  async groups(signal?: AbortSignal): Promise<OrderGroupCounts> {
    return (await this.http.request<OrderGroupCounts>('GET', 'orders/groups', { signal })).data;
  }
  async get(id: string, signal?: AbortSignal): Promise<OrderDetail> {
    return (await this.http.request<OrderDetail>('GET', `orders/${encodeURIComponent(id)}`, { signal })).data;
  }
  /** PC-56 HOTFIX-4 · A9 — a multi-seller checkout's group and EVERY order it created (the owning buyer or a moderator; else 404). */
  async checkoutGroup(groupId: string, signal?: AbortSignal): Promise<CheckoutGroupDetail> {
    return (await this.http.request<CheckoutGroupDetail>('GET', `orders/checkout-groups/${encodeURIComponent(groupId)}`, { signal })).data;
  }
  /** Order-tracking feed (buyer/seller): stamped order-status transitions + the shipment's status/location
   *  timeline (real per-step timestamps; lat/lng when a rider has posted a ping). No ETA is returned — the
   *  caller shows ETA as unknown rather than fabricating one. */
  async tracking(id: string, signal?: AbortSignal): Promise<OrderTracking> {
    return (await this.http.request<OrderTracking>('GET', `orders/${encodeURIComponent(id)}/tracking`, { signal })).data;
  }
  /** NOTIFY-1a — the buyer's 6-digit delivery code for this order, present ONLY while its shipment is out for delivery
   *  (`deliveryCode: null` otherwise, with the reason in `state`). Buyer-only server-side (seller/staff 403, stranger 404).
   *  The response is `no-store`: callers must not cache, log or put the code in a URL. */
  async deliveryCode(id: string, signal?: AbortSignal): Promise<OrderDeliveryCode> {
    return (await this.http.request<OrderDeliveryCode>('GET', `orders/${encodeURIComponent(id)}/delivery-code`, { signal })).data;
  }

  /** Buyer trust summary for the seller's accept/reject decision (seller/moderator only): the buyer's order
   *  counts in this tenant + their verified business type. Coarse, non-PII signals; no distance/tenure (§13). */
  async buyerSummary(id: string, signal?: AbortSignal): Promise<OrderBuyerSummary> {
    return (await this.http.request<OrderBuyerSummary>('GET', `orders/${encodeURIComponent(id)}/buyer-summary`, { signal })).data;
  }

  // --- lifecycle (idempotent transitions; the server re-validates state + ownership) ---
  confirm(id: string, idempotencyKey: string): Promise<{ ok: boolean }> { return this.transition(id, 'confirm', idempotencyKey); }
  markPacked(id: string, idempotencyKey: string): Promise<{ ok: boolean }> { return this.transition(id, 'packed', idempotencyKey); }
  markReady(id: string, idempotencyKey: string): Promise<{ ok: boolean }> { return this.transition(id, 'ready', idempotencyKey); }
  markDelivered(id: string, idempotencyKey: string): Promise<{ ok: boolean }> { return this.transition(id, 'delivered', idempotencyKey); }
  /** The buyer's "I received it" (or a moderator's completion). PC-56 STORE-3a · B5: idempotent on the key server-side; refused
   *  ORDER_COMPLETE_REQUIRES_ESCROW for a buyer whose order was never paid into escrow (nothing moves). */
  complete(id: string, idempotencyKey: string): Promise<{ ok: boolean }> { return this.transition(id, 'complete', idempotencyKey); }
  /** PC-56 STORE-3a · B2: a BUYER's cancel needs `reasonId` (the `cancel_reason` vocabulary — `lookups.values('cancel_reason')`) and, for a
   *  reason whose meta says textRequired (`other`), a `note` (≤ 280). Refused by name: CANCEL_REASON_REQUIRED / _UNKNOWN / CANCEL_NOTE_REQUIRED. */
  cancel(id: string, idempotencyKey: string, reasonId?: string, note?: string): Promise<{ ok: boolean }> {
    return this.http.request<{ ok: boolean }>('POST', `orders/${encodeURIComponent(id)}/cancel`, { idempotencyKey, body: { reasonId, ...(note ? { note } : {}) } }).then((r) => r.data);
  }
  /** Raise a dispute / report a problem with an order (free-text note; the server opens the case). */
  dispute(id: string, note: string, idempotencyKey: string): Promise<{ ok: boolean }> {
    return this.http.request<{ ok: boolean }>('POST', `orders/${encodeURIComponent(id)}/dispute`, { idempotencyKey, body: { note } }).then((r) => r.data);
  }

  /** Pay an awaiting-payment order from the buyer's OWN wallet balance (alternative to the gateway).
   *  Idempotent (Law 3); the server charges the order's authoritative total and fails closed if the
   *  wallet can't cover it. The order confirms shortly after (async, via the same path as a gateway pay). */
  payFromWallet(id: string, idempotencyKey: string): Promise<WalletPaymentResult> {
    return this.http.request<WalletPaymentResult>('POST', `orders/${encodeURIComponent(id)}/pay-from-wallet`, { idempotencyKey, body: {} }).then((r) => r.data);
  }

  private transition(id: string, action: string, idempotencyKey: string): Promise<{ ok: boolean }> {
    return this.http.request<{ ok: boolean }>('POST', `orders/${encodeURIComponent(id)}/${action}`, { idempotencyKey, body: {} }).then((r) => r.data);
  }

  // ---- PC-56 TENANT-3a · the order console (W133) + the record (W134). Staff scope server-side. ----

  /** W133's five working-view counts over the 15-state machine, plus `unmapped` (a status no tab claims). */
  async consoleViews(signal?: AbortSignal): Promise<OrderViewCounts> {
    return (await this.http.request<OrderViewCounts>('GET', 'orders/console/views', { signal })).data;
  }

  /** The staff worklist, one working view at a time, keyset cursor. */
  async consoleList(query: { view?: string; cursor?: string; limit?: number } = {}, signal?: AbortSignal): Promise<{ items: ConsoleOrderRow[]; nextCursor: string | null }> {
    return (await this.http.request<{ items: ConsoleOrderRow[]; nextCursor: string | null }>('GET', 'orders/console/list', { signal, query })).data;
  }

  /** W134's timeline: every recorded state hop (order_events). Party-scoped. */
  async events(id: string, signal?: AbortSignal): Promise<OrderTimelineEvent[]> {
    return (await this.http.request<OrderTimelineEvent[]>('GET', `orders/${encodeURIComponent(id)}/events`, { signal })).data;
  }

  /** W134's money box: frozen figures, each with the BASIS its number comes from. Party-scoped. */
  async money(id: string, signal?: AbortSignal): Promise<OrderMoneyBox> {
    return (await this.http.request<OrderMoneyBox>('GET', `orders/${encodeURIComponent(id)}/money`, { signal })).data;
  }
}
