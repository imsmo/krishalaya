// modules/payments/domain/payout-provider-reference.ts · PC-56 FOLLOW-20 P-1 — THE ONE REFERENCE THE PROVIDER SEES FOR A PAYOUT.
//
// MONEY TERRITORY (Law 9). RazorpayX documents `reference_id` as at most 40 characters, and the `X-Payout-Idempotency` header as 4–36
// characters of letters, digits, hyphen, underscore or space (mandatory since 15 March 2025). `payouts.idempotency_key` breaks both rules
// for every producer (`payout:<uuid>` = 43 with a colon; `loan-disb:<run>:<application>` = 83; `coop-run:<run>:<user>` = 82), so it is
// NOT what the provider is told. The provider reference is the payout's own id:
//   • `payouts.id` is `uuid` (36 characters, hex and hyphens) for every producer — it satisfies both documented rules;
//   • it is immutable: no role holds UPDATE on `payouts.id` (0260's column grants), so it is reproducible at send time, at status-pull time
//     and at entity-check time;
//   • it is unique per row, exactly as `idempotency_key` is (0006), so the provider dedupes a re-send of the SAME row (a timeout's retry, a
//     W145 requeue) and never two different rows.
// The SAME value goes in the create body's `reference_id`, the `x-payout-idempotency` header, the status pull's `reference_id` and the
// entity check. `idempotency_key` itself, and the wallet keys (`payout:<id>`, `payout-exec:<id>`, `payout-reverse:<id>`), are unchanged.

/** RazorpayX's documented maximum for `reference_id`. */
export const PROVIDER_REFERENCE_MAX = 40;
/** The reference the provider is told for this payout: its id (pure; the brief's `providerReferenceFor(payout) = payout.id`). `payouts.id`
 *  is a `uuid` column, so for every producer this is the canonical 36-character form, inside both documented rules
 *  (src/__tests__/follow20-provider-reference.spec.ts checks every producer's row shape). */
export function providerReferenceFor(payout: { readonly id: string }): string {
  return payout.id;
}
