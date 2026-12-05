// modules/identity/gateway/fund-account-deactivation.port.ts · PC-56 KYC-1c (D-18) · THE PAYOUT PROVIDER FORGETS AN ERASED PERSON.
//
// Built ONLY to RazorpayX's public documentation (Fund Accounts → "Activate or Deactivate a Fund Account"):
//   PATCH https://api.razorpay.com/v1/fund_accounts/:id     (HTTP Basic key:secret)
//     body { "active": false }
//   → 200, the fund account entity with "active": false.
//   An id RazorpayX does not know → 4xx whose error description says "… is not a valid id" — for an erasure that means the account
//   is already gone: recorded `already_gone`, never retried.
// NOT documented, and therefore NOT done: deactivating (or deleting) the RazorpayX CONTACT. There is no such field or call in the
// Contacts API, so the contact is refused BY NAME — `contact_deactivation_undocumented` — and the refusal is recorded in
// dsr_erasure_actions (class `razorpayx_contacts`, action `refused`) by kv_payout_forget_close (0256). Never call a guessed endpoint.
//
// The mapping from an HTTP answer to an outcome is PURE (mapDeactivationResponse) so it is pinned by unit tests; the adapter only does
// I/O. Nothing here logs a fund-account id (an id is personal data once linked to a person — the table keeps its SHA-256).
export const FUND_ACCOUNT_DEACTIVATOR = Symbol('FUND_ACCOUNT_DEACTIVATOR');

/** The refusal, by name, for the half of D-18 the provider does not document. */
export const CONTACT_DEACTIVATION_UNDOCUMENTED = 'contact_deactivation_undocumented';

export type DeactivationOutcome =
  | { kind: 'deactivated' }
  | { kind: 'already_gone' }
  /** a definitive answer that is not "done" (4xx other than "not a valid id") — final, recorded `provider_refused` */
  | { kind: 'refused'; code: string }
  /** try again later (network, timeout, 401/403/429/5xx, an answer we cannot read as inactive) */
  | { kind: 'retry'; code: string };

export interface FundAccountDeactivator {
  readonly providerCode: string;
  deactivate(fundAccountId: string): Promise<DeactivationOutcome>;
}

const NOT_A_VALID_ID = /is not a valid id/i;

/** PURE. HTTP status + parsed body → outcome. */
export function mapDeactivationResponse(status: number, body: unknown): DeactivationOutcome {
  const b = (body && typeof body === 'object' ? body : {}) as { active?: unknown; error?: { description?: unknown; code?: unknown } };
  if (status >= 200 && status < 300) {
    return b.active === false ? { kind: 'deactivated' } : { kind: 'retry', code: 'response_not_inactive' };
  }
  const description = typeof b.error?.description === 'string' ? b.error.description : '';
  if (status >= 400 && status < 500 && NOT_A_VALID_ID.test(description)) return { kind: 'already_gone' };
  if (status === 401 || status === 403) return { kind: 'retry', code: `http_${status}` };   // our key is wrong — fix and it drains
  if (status === 408 || status === 429 || status >= 500) return { kind: 'retry', code: `http_${status}` };
  if (status >= 400 && status < 500) return { kind: 'refused', code: `http_${status}` };
  return { kind: 'retry', code: `http_${status}` };
}
