// modules/identity/gateway/fund-account-validation.port.ts · PC-56 KYC-1b (E-3, founder D-3) · THE ₹1 BANK-ACCOUNT CHECK, AS A PORT.
//
// The adapter is RazorpayX Fund Account Validation, built ONLY to its public documentation (razorpay.com/docs/api/x/account-validation/,
// …/bank-account.md, razorpay.com/docs/webhooks/account-validation.md):
//   POST /v1/fund_accounts/validations   (HTTP Basic key:secret)
//     { account_number: <the PLATFORM's RazorpayX source account — not the payee's>, fund_account: { id: "fa_…" }, amount: 100 (paise),
//       currency: "INR", notes }
//   → { id: "fav_…", entity: "fund_account.validation", status: created | completed | failed, utr,
//       results: { account_status: active | invalid, registered_name, name_match_score, details }, status_details, … }
//   GET  /v1/fund_accounts/validations/:id   (fetch by id — the poll fallback)
//   webhooks fund_account.validation.completed / .failed — payload["fund_account.validation"].entity, signed over the RAW body
//   (the existing RazorpayX webhook signing; no event id in the body).
// NOT documented, and therefore NOT assumed: an idempotency header (our own key is (bank account, IST day) — 0255), and any name-match
// threshold (our rule decides — domain/name-match.ts). Not available in RazorpayX test mode (a live-mode check).
//
// What crosses the port: `FavResult`. The REGISTERED NAME is handed back to the service only to run the name rule IN MEMORY; it is never
// persisted, logged, audited, put in an outbox payload or an idempotency record.
export const FUND_ACCOUNT_VALIDATOR = Symbol('FUND_ACCOUNT_VALIDATOR');

export interface RequestValidationInput {
  /** our fund-account vault ref (RazorpayX `fa_…`) */
  fundAccountId: string;
  /** the deposit, paise (setting kyc.bank_validation.deposit_paise — 100, the documented amount) */
  amountPaise: number;
  /** ours, sent in `notes` for the vendor's dashboard — never trusted back (the tenant comes from OUR row) */
  validationId: string;
  tenantId: string;
}

export interface FavResult {
  favId: string;
  status: 'created' | 'completed' | 'failed';
  accountStatus: 'active' | 'invalid' | null;
  /** transient — for the name rule only. Never stored. */
  registeredName: string | null;
  /** recorded beside our verdict, never trusted alone (0–100, or null) */
  nameMatchScore: number | null;
  utr: string | null;
  failureReason: string | null;
}

export interface FundAccountValidator {
  readonly providerCode: string;
  requestValidation(input: RequestValidationInput): Promise<FavResult>;
  fetchValidation(favId: string): Promise<FavResult>;
}

/** Map a documented `fund_account.validation` entity (from the POST answer, the GET, or a webhook payload) to `FavResult`. Pure. */
export function mapFavEntity(e: unknown): FavResult | null {
  if (!e || typeof e !== 'object') return null;
  const x = e as Record<string, any>;
  if (typeof x.id !== 'string' || !/^fav_[A-Za-z0-9]+$/.test(x.id)) return null;
  const status = x.status === 'created' || x.status === 'completed' || x.status === 'failed' ? x.status : null;
  if (!status) return null;
  const r = (x.results && typeof x.results === 'object') ? x.results : {};
  const acct = r.account_status === 'active' || r.account_status === 'invalid' ? r.account_status : null;   // the failed sample sends ""
  const name = typeof r.registered_name === 'string' && r.registered_name.trim().length > 0 ? r.registered_name : null;
  const scoreN = typeof r.name_match_score === 'number' ? r.name_match_score : Number.NaN;
  const score = Number.isFinite(scoreN) ? Math.max(0, Math.min(100, Math.round(scoreN))) : null;
  const utr = typeof x.utr === 'string' && x.utr.length > 0 ? x.utr.slice(0, 60) : null;
  const sd = x.status_details && typeof x.status_details === 'object' ? x.status_details : null;
  const reasonRaw = typeof sd?.reason === 'string' ? sd.reason : null;
  const failureReason = status === 'failed' ? (reasonRaw && /^[a-z0-9_]{1,60}$/i.test(reasonRaw) ? reasonRaw.toLowerCase() : 'vendor_failed') : null;
  return { favId: x.id, status, accountStatus: acct, registeredName: name, nameMatchScore: score, utr, failureReason };
}
