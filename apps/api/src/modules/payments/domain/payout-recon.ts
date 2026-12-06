// modules/payments/domain/payout-recon.ts · PC-56 FOLLOW-19 R-1 / R-2 — PAYOUT RECONCILIATION, THE PURE PART.
//
// MONEY TERRITORY (Law 9). A payout the executor claimed can rest in `processing` for ever: the provider answered `processing` and the
// webhook never came, or the provider call threw (a timeout) and nobody knows whether the money left (F18-1). Reconciliation ASKS the
// provider — read only — and moves the payout to a terminal state only when the provider says that state DEFINITIVELY. Everything here is
// pure: how a provider answer is read (`payoutStatusFromEntity`, `payoutStatusFromList`), and the decision table (`reconActionFor`).
// Anything this file does not name changes nothing.
import { isProviderPayoutStatus, PayoutStatusResult, ProviderPayoutStatus } from '../gateway/payout-gateway.port';

/** A payout is a reconciliation candidate only after it has rested in `processing` this long (measured from `payouts.updated_at`, which
 *  the claim sets and nothing else writes while the payout is processing — the worker's payout-queue-monitor measures the same way).
 *  30 min: a RazorpayX IMPS payout normally settles, and its webhook arrives, in seconds to minutes; 30 min is six executor ticks and far
 *  beyond the 8 s provider timeout, so a pull never races a live send (which also holds the row lock); and it is short enough that a
 *  farmer whose money left is not told "processing" for hours. TODO(FOLLOW-19): a platform setting. */
export const PAYOUT_RECON_GRACE_MINUTES = 30;
/** A payout the provider has never heard of (`not_found`) is NEVER failed and NEVER re-sent: it stays `processing`, is counted, and once
 *  it has been processing this long, ONE ops alert is raised for it (audit + outbox, no amount, no account). 24 h: RazorpayX retries a
 *  webhook for 24 h, and the worker's daily recon pages on `stuck_processing` at the same age. TODO(FOLLOW-19): a platform setting. */
export const PAYOUT_RECON_ESCALATE_HOURS = 24;
/** The bounded batch per tick (oldest first). */
export const PAYOUT_RECON_BATCH = 100;

/** The audit actions reconciliation writes (one per settled payout; one per escalation). */
export const PAYOUT_RECON_AUDIT_SETTLED = 'payout.reconciled';
export const PAYOUT_RECON_AUDIT_ESCALATED = 'payout.recon_escalated';
/** The ops signal for a payout the provider does not know, 24 h on. No amount, no account. */
export const PAYOUT_RECON_UNRESOLVED_EVENT = 'payments.payout_recon_unresolved';

const unknown = (reason: string): PayoutStatusResult => ({ outcome: 'unknown', reason });

/** One RazorpayX payout entity → `found` or `unknown`. It must be a payout with an id, a DOCUMENTED status, and EXACTLY the reference we
 *  sent (and, when we asked by id, exactly that id). */
export function payoutStatusFromEntity(e: unknown, ref: { gatewayPayoutId?: string; referenceId: string }): PayoutStatusResult {
  if (!e || typeof e !== 'object') return unknown('shape');
  const o = e as Record<string, unknown>;
  if (o.entity !== undefined && o.entity !== 'payout') return unknown('shape');
  if (typeof o.id !== 'string' || o.id.length === 0) return unknown('shape');
  if (ref.gatewayPayoutId !== undefined && o.id !== ref.gatewayPayoutId) return unknown('id_mismatch');
  if (o.reference_id !== ref.referenceId) return unknown('reference_mismatch');
  if (!isProviderPayoutStatus(o.status)) return unknown('status_unmapped');
  return { outcome: 'found', gatewayPayoutId: o.id, status: o.status };
}

/** A RazorpayX collection (`GET /v1/payouts?account_number=…&reference_id=…`) → one answer. Only an EMPTY collection is `not_found`;
 *  exactly one item carrying our reference is `found`; more than one item (matching or not) is `unknown` — never a guess. */
export function payoutStatusFromList(body: unknown, referenceId: string): PayoutStatusResult {
  if (!body || typeof body !== 'object') return unknown('shape');
  const items = (body as Record<string, unknown>).items;
  if (!Array.isArray(items)) return unknown('shape');
  if (items.length === 0) return { outcome: 'not_found' };
  if (items.length > 1) return unknown('multiple_matches');
  return payoutStatusFromEntity(items[0], { referenceId });
}

/** The webhook's two outcomes for a payout that did NOT pay out, plus `processed`. Reconciliation settles ONLY through the webhook's own
 *  path (`RazorpayPayoutWebhookHandler.settleProcessing`), so it speaks the webhook's words. */
export type ReconSettleOutcome = 'processed' | 'failed' | 'reversed';

export type ReconAction =
  | { kind: 'settle'; outcome: ReconSettleOutcome; gatewayPayoutId: string; providerStatus: ProviderPayoutStatus }
  | { kind: 'record_id'; gatewayPayoutId: string; providerStatus: ProviderPayoutStatus }
  | { kind: 'not_found' }
  | { kind: 'unknown'; reason: string };

/** THE DECISION TABLE (brief R-2). This is the whole rule; any case not listed changes nothing.
 *   found processed                      → settle as the webhook's `payout.processed` (→ success)
 *   found reversed                       → settle as the webhook's `payout.reversed` (funds back exactly as the webhook does it)
 *   found rejected / failed / cancelled  → settle as the webhook's `payout.failed` (the definitive-failure reversal)
 *   found queued / pending / processing  → keep the gateway id if it was missing; status unchanged
 *   not_found                            → unchanged (never failed, never re-sent); counted; escalated once after 24 h
 *   unknown                              → unchanged */
export function reconActionFor(r: PayoutStatusResult): ReconAction {
  if (r.outcome === 'not_found') return { kind: 'not_found' };
  if (r.outcome !== 'found') return { kind: 'unknown', reason: r.outcome === 'unknown' ? r.reason : 'unexpected' };
  const id = r.gatewayPayoutId; const s = r.status;
  switch (s) {
    case 'processed': return { kind: 'settle', outcome: 'processed', gatewayPayoutId: id, providerStatus: s };
    case 'reversed': return { kind: 'settle', outcome: 'reversed', gatewayPayoutId: id, providerStatus: s };
    case 'rejected': case 'failed': case 'cancelled': return { kind: 'settle', outcome: 'failed', gatewayPayoutId: id, providerStatus: s };
    case 'queued': case 'pending': case 'processing': return { kind: 'record_id', gatewayPayoutId: id, providerStatus: s };
    default: return { kind: 'unknown', reason: 'status_unmapped' };
  }
}

/** The failure code a reconciled failure carries (`payouts.failure_code`): the provider's own word, prefixed so it is never mistaken for a
 *  code the provider sent on a webhook. mapProviderFailureCode buckets it as 'other' unless it is one of its known words. */
export function reconFailureCode(providerStatus: ProviderPayoutStatus): string { return `recon_${providerStatus}`; }

/** Escalate a `not_found` payout once it has been processing at least PAYOUT_RECON_ESCALATE_HOURS (DB clock, minutes). */
export function shouldEscalate(ageMinutes: number): boolean { return ageMinutes >= PAYOUT_RECON_ESCALATE_HOURS * 60; }
/** A payout is examined only once it has been processing at least PAYOUT_RECON_GRACE_MINUTES (DB clock, minutes). */
export function pastGrace(ageMinutes: number): boolean { return ageMinutes >= PAYOUT_RECON_GRACE_MINUTES; }
