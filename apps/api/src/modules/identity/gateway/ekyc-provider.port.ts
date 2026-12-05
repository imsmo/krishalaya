// modules/identity/gateway/ekyc-provider.port.ts
// PC-56 KYC-1b (E-1, founder D-6 / D-12) · THE VENDOR-NEUTRAL IDENTITY PORT, DIGILOCKER-SHAPED.
//
// Krishalaya owns the POLICY (which checks, consent, the daily caps, the name rule, what is kept) and the SESSION state; the vendor owns
// the identity proof. The shape is the one the law allows for Aadhaar (D-6: DigiLocker only — no Aadhaar number typed into the app, no
// Aadhaar OTP through us):
//   1. startIdentityCheck(subject, purpose, consentId, state) → { redirectUrl, sessionRef } — the person goes to the vendor's consent
//      screen; `state` is our one-use nonce (we store only its hash);
//   2. the vendor's callback / webhook is A HINT ONLY: `verifyCallback` checks its signature (each adapter its own scheme) and yields
//      nothing but the vendor's session reference — never a verdict;
//   3. the server FETCHES THE RESULT ITSELF (`fetchResult(sessionRef)`, server-to-server with the vendor credentials) and that, mapped
//      through `pickIdentityResult`, is the only thing that can verify anybody;
//   4. PAN and GSTIN are synchronous checks (`verifyPan`, `verifyGstin`); the GSTIN check character is validated locally first.
// WHAT AN ADAPTER MAY RETURN is `IdentityResult` and nothing more: verified, last-4, the name on record (compared by the server and then
// DISCARDED — never persisted, never logged, never audited), the vendor's own name-match boolean, the document kind, the validity
// instant, a vendor reference. No photo, no address, no date of birth, no XML, no full number — `pickIdentityResult` drops everything
// else, and the conformance kit (`__tests__/ekyc-adapter.conformance.ts`) proves it per adapter against a stub server.
// Adapters are resilience-wrapped and DEGRADE (a typed EkycProviderError, 503) rather than hang (Law 12). They log nothing about a person.
//
// D-12: NO VENDOR'S API IS INVENTED. Karza and Digio publish no public specification; their adapters are written only from the founder's
// contract documents. Until then their kinds bind `NotOfferedEkycProvider('awaiting_contract')` (see ekyc-vendor.registry.ts).
export const EKYC_PROVIDER = Symbol('EKYC_PROVIDER');

/** What a vendor check proves. */
export type IdentityDocKind = 'aadhaar_digilocker' | 'pan' | 'gstin';
export type IdentityPurpose = 'aadhaar_digilocker';

/** Who is being checked, as the vendor may know them: OUR opaque session id and the platform's own record of the name (never typed). */
export interface IdentitySubject { reference: string; fullName: string | null }

export interface StartIdentityCheckInput {
  subject: IdentitySubject;
  purpose: IdentityPurpose;
  consentId: string;
  /** Our one-use nonce for this redirect (the vendor echoes it); only its sha256 is stored. */
  state: string;
}
export interface StartIdentityCheckResult { redirectUrl: string; sessionRef: string }

/** A callback, after its signature was checked: WHICH session to go and look at — and nothing else. */
export interface CallbackHint { sessionRef: string }
export type CallbackVerdict = { ok: true; hint: CallbackHint } | { ok: false; reason: 'signature' | 'unparseable' };

/** The ONLY result shape that crosses the port (D-6). */
export interface IdentityResult {
  status: 'verified' | 'failed' | 'pending';
  verified: boolean;
  /** last four characters of the document number (Aadhaar: digits) — nothing more. */
  last4: string | null;
  /** the name on the document / registry — compared by the server, then discarded. Never persisted or logged. */
  nameOnRecord: string | null;
  /** the vendor's own name-match signal, recorded beside ours — never the deciding vote. */
  nameMatch: boolean | null;
  docType: IdentityDocKind;
  /** when the vendor attested it (ISO), if it says. */
  validAt: string | null;
  /** an opaque vendor reference for the check (synchronous checks) — no id material. */
  vendorRef: string | null;
  /** a short machine reason when not verified — never an id or a name. */
  failureReason: string | null;
}
export const IDENTITY_RESULT_KEYS = ['status', 'verified', 'last4', 'nameOnRecord', 'nameMatch', 'docType', 'validAt', 'vendorRef', 'failureReason'] as const;

/** Build an IdentityResult from loose adapter values, keeping ONLY the allowed fields and their allowed shapes. */
export function pickIdentityResult(v: {
  status?: unknown; last4?: unknown; nameOnRecord?: unknown; nameMatch?: unknown; docType: IdentityDocKind; validAt?: unknown;
  vendorRef?: unknown; failureReason?: unknown;
}): IdentityResult {
  const status = v.status === 'verified' || v.status === 'failed' ? v.status : 'pending';
  const l4raw = typeof v.last4 === 'string' ? v.last4.replace(/\s+/g, '').toUpperCase() : '';
  const last4 = /^[0-9A-Z]{4}$/.test(l4raw) ? l4raw : (l4raw.length > 4 && /^[0-9A-Z]+$/.test(l4raw) ? l4raw.slice(-4) : null);
  const name = typeof v.nameOnRecord === 'string' && v.nameOnRecord.trim().length > 0 ? v.nameOnRecord.trim().slice(0, 200) : null;
  const validAt = typeof v.validAt === 'string' && !Number.isNaN(Date.parse(v.validAt)) ? new Date(v.validAt).toISOString() : null;
  const vendorRef = typeof v.vendorRef === 'string' && /^[A-Za-z0-9_\-:.]{1,120}$/.test(v.vendorRef) ? v.vendorRef : null;
  const failureReason = status === 'verified' ? null
    : (typeof v.failureReason === 'string' && /^[a-z0-9_]{1,60}$/.test(v.failureReason) ? v.failureReason : (status === 'failed' ? 'vendor_failed' : null));
  return {
    status, verified: status === 'verified', last4, nameOnRecord: name,
    nameMatch: v.nameMatch === true ? true : v.nameMatch === false ? false : null,
    docType: v.docType, validAt, vendorRef, failureReason,
  };
}

export type NotOfferedReason = 'no_provider' | 'awaiting_contract';

export interface EkycProvider {
  /** The provider's OWN code — what `ekyc_sessions.provider_code`, `verify_method` and the audit row record. Never a generic 'http'. */
  readonly providerCode: string;
  /** false = eKYC is not offered (no vendor, or the vendor's adapter awaits its contract) — refused EKYC_NOT_OFFERED before anything. */
  readonly offered: boolean;
  /** Why not, when not offered. */
  readonly notOfferedReason?: NotOfferedReason;
  /** A paid check is metered against the daily cap and needs a price (kyc.price_paise.*); the dev/test fakes are free. */
  readonly paid: boolean;
  startIdentityCheck(input: StartIdentityCheckInput): Promise<StartIdentityCheckResult>;
  /** Check a callback's signature (the adapter's own scheme) and return the session reference it names. Never calls the vendor. */
  verifyCallback(input: { rawBody: string; headers: Record<string, string | undefined> }): CallbackVerdict;
  /** The server's own fetch of a session's result. */
  fetchResult(sessionRef: string): Promise<IdentityResult>;
  verifyPan(input: { pan: string; fullName: string | null }): Promise<IdentityResult>;
  verifyGstin(input: { gstin: string }): Promise<IdentityResult>;
}
