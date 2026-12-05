// modules/identity/domain/identity.errors.ts · typed domain errors with stable codes.
import { DomainError } from '../../../shared/errors/app-error';

export class UserNotFoundError extends DomainError {
  constructor(ref: string) { super('USER_NOT_FOUND', `User ${ref} not found`, 404); }
}
export class InvalidPhoneError extends DomainError {
  constructor() { super('INVALID_PHONE', 'Phone number is not a valid E.164 number', 422); }
}
export class UserNotActiveError extends DomainError {
  constructor(status: string) { super('USER_NOT_ACTIVE', `User is ${status}`, 403, { status }); }
}
/**
 * PC-56 TENANT-1b-2. **DISTINCT FROM `UserNotActiveError`, AND THE DIFFERENCE IS THE WHOLE FEATURE.**
 *
 * `UserNotActiveError` means the PLATFORM has stopped this person — every tenant, every surface. This one means ONE
 * organisation has suspended their membership, and the app must be able to tell the member which it is: "your access to
 * Anand FPO is paused" is actionable, "your account is suspended" when they can still trade through their other FPO is a
 * lie that sends them to the wrong support desk. The tenant is NOT named in the message the client renders from the code
 * alone — the console supplies its own name — but the code is separate so the client can choose the right sentence.
 */
export class TenantMembershipSuspendedError extends DomainError {
  constructor() {
    super('TENANT_MEMBERSHIP_SUSPENDED', 'Your membership of this organisation is currently suspended', 403,
      { scope: 'tenant' });
  }
}
export class IllegalUserTransitionError extends DomainError {
  constructor(from: string, to: string) { super('USER_ILLEGAL_TRANSITION', `Cannot move user ${from}→${to}`, 409, { from, to }); }
}
/**
 * PC-56 STORE-1a · A2(c) — the code did not sign the person in, and WHICH of the three it was rides `details` (the code and status are
 * unchanged, so every existing client still reads OTP_INVALID/401): `wrong` (with `attemptsLeft` on this code), `expired` (no live code —
 * it timed out, was consumed, or was never sent), `locked` (the attempt cap was reached; `retryAfterSec` until a new code can be tried).
 * None of the three says whether the number has an account: every number gets a code (enumeration-safe), so none can.
 */
export interface OtpFailureDetails { reason: 'wrong' | 'expired' | 'locked'; attemptsLeft: number; retryAfterSec?: number }
export class InvalidOtpError extends DomainError {
  constructor(details?: OtpFailureDetails) { super('OTP_INVALID', 'Invalid or expired verification code', 401, details ? { ...details } : undefined); }
}
/**
 * PC-56 STORE-1a · A2(d) (founder D6) — a channel this platform cannot deliver a code on. `ivr` (voice) has no gateway
 * (apps/ivr-ussd-gateway is an intentionally unimplemented placeholder) and `whatsapp` has no OTP sender; before this the DTO accepted
 * both and the service silently sent an SMS. Refused BY NAME, before any code is issued (no rate-limit budget spent, nothing sent).
 */
export class OtpChannelUnavailableError extends DomainError {
  constructor(channel: string) { super('OTP_CHANNEL_UNAVAILABLE', `Codes cannot be sent by ${channel} — only by SMS`, 409, { channel, available: ['sms'] }); }
}
/** PC-56 STORE-1a · A3 — sign-in needs a tenant: the body named none and the request's context resolved no LIVE tenant. */
export class TenantRequiredForAuthError extends DomainError {
  constructor() { super('TENANT_REQUIRED', 'Name the organisation to sign in to (tenantId), or call from a storefront that resolves one', 422); }
}
export class PhoneAlreadyInUseError extends DomainError {
  constructor() { super('PHONE_IN_USE', 'That phone number is already registered to another account', 409); }
}
/** PC-56 HOTFIX-10 · H10-1 (survey OPS-1 F-1, founder Q9-A). An assisted create (`POST /v1/users`) on a phone that already has an account
 *  ANYWHERE on the platform. The refusal says only that — no id, no name, no field about the person at any depth (`details` is empty) —
 *  and it is thrown before anything is written. A desk must never be able to look a person up by their phone number. */
export class UserPhoneAlreadyRegisteredError extends DomainError {
  constructor() { super('USER_PHONE_ALREADY_REGISTERED', 'This number already has an account. She signs in herself, on her own phone.', 409, {}); }
}
export class InvalidRefreshError extends DomainError {
  constructor() { super('REFRESH_INVALID', 'Refresh token is invalid, expired, or revoked', 401); }
}
export class RoleNotFoundError extends DomainError {
  constructor(ref: string) { super('ROLE_NOT_FOUND', `Role ${ref} not found`, 404); }
}
export class RoleAlreadyAssignedError extends DomainError {
  constructor() { super('ROLE_ALREADY_ASSIGNED', 'User already holds this role in this tenant', 409); }
}
export class RoleNotApprovedError extends DomainError {
  constructor() { super('ROLE_NOT_APPROVED', 'Role assignment requires approval before activation', 409); }
}
export class KycNotFoundError extends DomainError {
  constructor(id: string) { super('KYC_NOT_FOUND', `KYC document ${id} not found`, 404); }
}
export class IllegalKycTransitionError extends DomainError {
  constructor(from: string, to: string) { super('KYC_ILLEGAL_TRANSITION', `Cannot move KYC ${from}→${to}`, 409, { from, to }); }
}
export class ConcurrencyError extends DomainError {
  constructor(entity: string, id: string) { super('CONCURRENCY_CONFLICT', `${entity} ${id} was modified concurrently; retry`, 409); }
}
export class UnderageError extends DomainError {
  constructor(minAge: number) { super('UNDERAGE', `Must be at least ${minAge} years old for this role`, 422, { minAge }); }
}

// --- self-serve onboarding (KV-BL-066) ---
export type SelfServeIneligibleReason = 'platform_role' | 'invite_only' | 'not_pilot_ga' | 'unknown_role';
/** A role code submitted to POST /v1/onboarding/roles that this pilot will not self-grant. Always 403 —
 *  never 404 — so we don't leak which role codes exist vs. don't via status-code enumeration. */
export class SelfServeRoleNotEligibleError extends DomainError {
  constructor(roleCode: string, reason: SelfServeIneligibleReason) {
    const messages: Record<SelfServeIneligibleReason, string> = {
      platform_role: `'${roleCode}' is a platform role and can never be self-assigned`,
      invite_only: `'${roleCode}' is invite-only; ask your tenant admin to assign it`,
      not_pilot_ga: `'${roleCode}' is not yet available for self-serve onboarding at pilot`,
      unknown_role: `'${roleCode}' is not a recognised role`,
    };
    super('SELFSERVE_ROLE_NOT_ELIGIBLE', messages[reason], 403, { role: roleCode, reason });
  }
}

// --- bank accounts (KV-BL-067 follow-up) ---
/** S3 review finding mirrored on the identity side: adding a NEW payout destination (add /
 *  addFullBankAccount / the tokenise path) must never be reachable by a caller whose kyc_status is
 *  none/pending/rejected/expired on every active role in this tenant — only 'verified' proceeds.
 *  Mirrors modules/payments' KycRequiredError (403, deliberately generic message — never echoes back
 *  which kyc_status the caller is actually in; no enumeration of verification state). The EXISTING
 *  bank-accounts GET/list stays ungated — it's read-only and adds nothing an attacker couldn't already
 *  infer from a 403 on the write path. */
export class BankAccountKycRequiredError extends DomainError {
  constructor() { super('BANK_ACCOUNT_KYC_REQUIRED', 'Complete KYC verification before adding a payout destination', 403); }
}

// --- eKYC (P0-11) ---
/** The submitted Aadhaar/PAN failed format/checksum validation — rejected BEFORE any provider call (anti-abuse). */
export class InvalidGovIdError extends DomainError {
  constructor(docType: string) { super('EKYC_INVALID_ID', `The supplied ${docType} is not a valid number`, 422, { docType }); }
}
/** The external eKYC provider was unreachable / errored after resilience exhausted — degrade, surface 503. */
export class EkycProviderError extends DomainError {
  constructor(reason = 'eKYC provider unavailable') { super('EKYC_PROVIDER_UNAVAILABLE', reason, 503); }
}
/** No live eKYC session for this id (wrong id / not the caller's / already terminal) — 404 (no enumeration). */
export class EkycSessionNotFoundError extends DomainError {
  constructor(id: string) { super('EKYC_SESSION_NOT_FOUND', `eKYC session ${id} not found`, 404, { id }); }
}
/** OTP verification failed (wrong/expired) — the session counts the attempt and may lock. Never echoes the id. */
export class EkycVerificationFailedError extends DomainError {
  constructor(reason = 'verification failed') { super('EKYC_VERIFICATION_FAILED', reason, 422, { reason }); }
}
/** Too many failed OTP attempts — the session is locked (abuse cap). */
export class EkycTooManyAttemptsError extends DomainError {
  constructor() { super('EKYC_TOO_MANY_ATTEMPTS', 'Too many failed attempts; start a new verification', 429); }
}
// --- PC-56 KYC-1a · every eKYC refusal by name (i18n `error.<CODE>` in core/i18n/locales en/hi/gu) ---
/** E-1 · eKYC is not offered: no vendor is configured (`no_provider`) or the founder's switch `kyc_ekyc` is OFF (`switched_off`).
 *  Refused BEFORE a session, an outbox row, a counter tick or a provider call exists. */
/** PC-56 KYC-1b (D-12): `awaiting_contract` — the configured vendor (karza / digio) has no adapter until its contract docs arrive. */
export type EkycNotOfferedReason = 'no_provider' | 'switched_off' | 'awaiting_contract';
export class EkycNotOfferedError extends DomainError {
  constructor(reason: EkycNotOfferedReason) { super('EKYC_NOT_OFFERED', 'Identity verification through a provider is not offered yet. Your cooperative can check your documents instead.', 503, { reason }); }
}
/** E-3 · no current consent (purpose `kyc_identity_verification`, latest decision a grant) — nothing is sent to any provider. */
export const KYC_CONSENT_PURPOSE = 'kyc_identity_verification';
export class EkycConsentRequiredError extends DomainError {
  constructor() { super('EKYC_CONSENT_REQUIRED', 'Agree to the identity-check notice first. Nothing was sent.', 403, { purposeCode: KYC_CONSENT_PURPOSE }); }
}
/** E-10 · the per-person daily start limit (setting `kyc.max_ekyc_starts_per_user_per_day`, 3) is reached for this IST day. */
export class EkycDailyLimitError extends DomainError {
  constructor(limit: number) { super('EKYC_DAILY_LIMIT', `You can start identity verification ${limit} times a day. Try again tomorrow.`, 429, { limit }); }
}
/** D-2 · a PAID check cannot run: its price is unset, the cap is unset, or the day's cap is reached. By name — never by guessing a price. */
export type KycSpendRefusal = 'kyc_price_unset' | 'kyc_cap_unset' | 'kyc_budget_exhausted';
export class KycSpendRefusedError extends DomainError {
  constructor(reason: KycSpendRefusal) { super(reason.toUpperCase(), `This check cannot run today (${reason}). Nothing was sent.`, 503, { reason }); }
}
/** E-6 · a payout destination is never created from a vault reference the CLIENT supplies — only from the server's own tokenisation. */
export class BankVaultRefFromClientError extends DomainError {
  constructor() { super('BANK_VAULT_REF_FROM_CLIENT', 'A payout account is added only through the server\'s own tokenisation; a client-supplied vault reference is refused.', 422); }
}
/** E-6 · a BANK account is added through POST /v1/bank-accounts/tokenise (the server tokenises it), never through the plain add. */
export class BankAccountNeedsTokeniseError extends DomainError {
  constructor() { super('BANK_ACCOUNT_NEEDS_TOKENISE', 'Add a bank account with its account number and IFSC; the server tokenises it.', 422); }
}
/** E-6 · a UPI destination needs a valid UPI ID (the server derives its own reference from it). */
export class BankUpiIdInvalidError extends DomainError {
  constructor() { super('BANK_UPI_ID_INVALID', 'Enter a valid UPI ID.', 422); }
}
/** E-8 · business KYC: nobody reviews their own profile, and the submitter is never its checker. Every refusal at once. */
export type BusinessKycReviewRefusal = 'OWN_PROFILE' | 'MAKER_IS_CHECKER';
export class BusinessKycReviewRefusedError extends DomainError {
  constructor(readonly refusals: BusinessKycReviewRefusal[]) {
    super('BUSINESS_KYC_REVIEW_REFUSED', `refused: ${refusals.join(', ')}`, 422, { refusals });
  }
}
// --- PC-56 KYC-1b · the vendor doors, every refusal by name (i18n `error.<CODE>` in core/i18n/locales en/hi/gu) ---
/** D-6 · the KYC-1a Aadhaar-number + OTP route is retired: Aadhaar goes only through DigiLocker; PAN / GSTIN have their own checks. */
export class EkycFlowRetiredError extends DomainError {
  constructor() { super('EKYC_FLOW_RETIRED', 'Aadhaar is checked only through DigiLocker now. No Aadhaar number or OTP is taken by the app.', 410, { use: ['POST /v1/kyc/ekyc/start', 'POST /v1/kyc/ekyc/pan', 'POST /v1/kyc/ekyc/gstin'] }); }
}
/** E-1 · a vendor callback whose signature does not verify — nothing is looked up, nothing changes. */
export class IdentityCallbackRefusedError extends DomainError {
  constructor(reason: 'signature' | 'unparseable' | 'unknown_session') { super('IDENTITY_CALLBACK_REFUSED', 'identity callback refused', reason === 'unknown_session' ? 404 : 403, { reason }); }
}
/** E-1 · a GSTIN whose check character (mod-36) is wrong — refused before anything is counted or sent. */
export class GstinChecksumError extends DomainError {
  constructor() { super('GSTIN_CHECKSUM_INVALID', 'That GSTIN is not valid (its last character does not check out). Nothing was sent.', 422); }
}
/** E-4 · the account has not passed the ₹1 check AND the name rule — no money moves to it. `reason` says why, plainly. */
export type BankNotVerifiedReason = 'switched_off' | 'not_checked' | 'in_progress' | 'name_mismatch' | 'failed' | 'invalid' | 'rejected';
export class BankNotVerifiedError extends DomainError {
  constructor(reason: BankNotVerifiedReason) { super('BANK_NOT_VERIFIED', 'This bank account is not verified yet, so no money can be sent to it.', 409, { reason }); }
}
/** D-13 · a decision on a name mismatch refused — every refusal at once (second person, a mismatch to decide, a written reason). */
export class BankValidationReviewRefusedError extends DomainError {
  constructor(readonly refusals: string[]) { super('BANK_VALIDATION_REVIEW_REFUSED', `refused: ${refusals.join(', ')}`, 422, { refusals }); }
}
export class BankValidationNotFoundError extends DomainError {
  constructor(id: string) { super('BANK_VALIDATION_NOT_FOUND', `bank check ${id} not found`, 404, { id }); }
}
export class IllegalEkycTransitionError extends DomainError {
  constructor(from: string, to: string) { super('EKYC_ILLEGAL_TRANSITION', `Cannot move eKYC session ${from}→${to}`, 409, { from, to }); }
}

/** PC-56 TENANT-9a · a KYC desk submission or act refused — every refusal at once, each by name (W2319: "every invalid
 *  field is listed with its reason"; W2325: "the failure reason and a retry path"). Nothing was written. */
export class KycDeskRefusedError extends DomainError {
  constructor(readonly refusals: ReadonlyArray<{ field?: string | null; code: string }>) {
    super('KYC_DESK_REFUSED', `refused: ${refusals.map((r) => r.code).join(', ')}`, 422, { refusals });
  }
}
/** PC-56 TENANT-9a · the desk's reads need `kyc.review` or `kyc.manage` (W121's restricted state). */
export class KycDeskRestrictedError extends DomainError {
  constructor() { super('KYC_DESK_RESTRICTED', 'the KYC desk needs kyc.review or kyc.manage', 403); }
}

/** PC-56 OPS-1c · founder Q8-A (2026-11-05) — the consent route's half of HOTFIX-10's H10-3. A consent that lets a HELPER act for a person
 *  (`on_behalf_listing`, or any `on_behalf_*` purpose) recorded WITH a helper named on it (`assistedBy`) is exactly the grant the ambassador
 *  on-behalf listing gate accepts (`isGranted(..., assistedBy = this ambassador)`). A desk-recorded consent counts only after her own OTP, and
 *  no OTP-bound consent exists yet — so this pairing is refused BY NAME, 422, before anything is written, on every route that records a
 *  consent (`POST /v1/consents` and assisted onboarding both reach `ConsentService.grant`). The same purpose WITHOUT a helper named stays hers
 *  to give in her own sign-in (the tenant staff listing desk's gate, W125, reads it without `assistedBy`). */
export const CONSENT_HELPER_NOT_RECORDED_SENTENCE = 'A consent that lets a helper act for her is not recorded with a helper named on it. She gives it herself, in her own sign-in, without naming a helper. Nothing was recorded.';
export class ConsentHelperNotRecordedError extends DomainError {
  constructor(purposeCode: string) { super('CONSENT_HELPER_NOT_RECORDED', CONSENT_HELPER_NOT_RECORDED_SENTENCE, 422, { purposeCode }); }
}
/** PURE: is this consent an on-behalf purpose with a helper named? (case- and space-insensitive purpose; any non-empty `assistedBy`). */
export function namesHelperOnBehalf(dto: { purposeCode: string; assistedBy?: string | null }): boolean {
  return dto.purposeCode.trim().toLowerCase().startsWith('on_behalf') && typeof dto.assistedBy === 'string' && dto.assistedBy.length > 0;
}
