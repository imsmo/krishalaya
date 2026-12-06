// modules/payments/gateway/payout-gateway.port.ts
// Gateway-agnostic port for money-OUT disbursements (RazorpayX, …). Adapters are resilience-wrapped.
// createPayout returns a DEFINITIVE outcome — never throws for a business rejection (so we can
// safely reverse the reservation); it only throws InfraError for ambiguous transport failures
// (timeout/5xx), in which case the caller leaves the payout QUEUED and retries (idempotent on the
// payout's provider reference, = payouts.id since PC-56 FOLLOW-20 P-1) — we must NEVER auto-reverse an ambiguous disbursement (double-pay risk).
export const PAYOUT_GATEWAY = Symbol('PAYOUT_GATEWAY');

export interface CreatePayoutInput {
  /** PC-56 FOLLOW-20 P-2: the payout's tenant, sent as `notes.tenant_id` — the key the payout webhook's `parse` reads to find the tenant. */
  tenantId: string;
  /** PC-56 FOLLOW-20 P-2: the payout's id, sent as `notes.payout_id`. No other note is ever sent (no name, phone, account or amount). */
  payoutId: string;
  amountMinor: bigint;
  currencyCode: string;
  fundAccountRef: string;      // gateway fund-account/vault token (bank_accounts.vault_ref) — never raw bank details
  /** PC-56 FOLLOW-20 P-1: `providerReferenceFor(payout)` (= payouts.id, 36 characters). Sent as BOTH the body's `reference_id` and the
   *  `x-payout-idempotency` header; the PSP dedups on it. Never `payouts.idempotency_key` (too long for RazorpayX's documented rules). */
  providerReference: string;
  purpose?: string;
}

export interface CreatePayoutResult {
  gatewayPayoutId: string;
  /** 'success' = settled synchronously (sandbox/instant); 'processing' = async, a webhook confirms;
   *  'failed' = DEFINITIVE rejection (e.g. invalid account) → safe to reverse the reservation. */
  status: 'success' | 'processing' | 'failed';
  failureCode?: string;
  failureReason?: string;
}

/** PC-56 FOLLOW-19 R-1 · the provider's payout statuses, as RazorpayX documents them. Anything else the provider says is `unknown`. */
export const PROVIDER_PAYOUT_STATUSES = ['queued', 'pending', 'processing', 'processed', 'reversed', 'rejected', 'cancelled', 'failed'] as const;
export type ProviderPayoutStatus = (typeof PROVIDER_PAYOUT_STATUSES)[number];
export function isProviderPayoutStatus(s: unknown): s is ProviderPayoutStatus {
  return typeof s === 'string' && (PROVIDER_PAYOUT_STATUSES as readonly string[]).includes(s);
}

/** What the provider was told about a payout: its own id when we hold one, and always the reference we sent
 *  (PC-56 FOLLOW-20 P-1: `providerReferenceFor(payout)` = payouts.id — the same value createPayout sent). */
export interface PayoutStatusRef { gatewayPayoutId?: string; referenceId: string; }

/** PC-56 FOLLOW-19 R-1 · a READ-ONLY status pull. Exactly one of three answers, never a guess:
 *  `found` (one payout, its id and a documented status), `not_found` (the provider has no payout for this reference),
 *  `unknown` (anything else: a non-2xx, a timeout, a parse failure, an undocumented status, more than one match, a mismatched reference). */
export type PayoutStatusResult =
  | { outcome: 'found'; gatewayPayoutId: string; status: ProviderPayoutStatus }
  | { outcome: 'not_found' }
  | { outcome: 'unknown'; reason: string };

export interface PayoutGateway {
  readonly providerCode: string;
  createPayout(input: CreatePayoutInput): Promise<CreatePayoutResult>;
  /** PC-56 FOLLOW-19 R-1 · READ ONLY: it never creates, retries, cancels or re-sends anything. Never throws: a failure is `unknown`. */
  getPayoutStatus(ref: PayoutStatusRef): Promise<PayoutStatusResult>;
}
