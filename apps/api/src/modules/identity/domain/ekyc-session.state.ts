// modules/identity/domain/ekyc-session.state.ts · eKYC session lifecycle (Law 5: explicit state machine).
//
// PC-56 KYC-1b (E-1) · THE DIGILOCKER SHAPE. A vendor identity check is a redirect, a callback and a server-side fetch:
//
//   created ──(the vendor gave a redirect URL)──▶ redirected ──(the vendor's callback arrived: a HINT, signature checked)──▶ callback_received
//      │                                             │                                                                         │
//      │                                             └──────────(the SERVER fetched the result itself)──────────┐              │
//      │                                                                                                         ▼              ▼
//      └──(vendor refused / unreachable)──▶ failed                                         verified | failed  ◀──(the server's fetch)
//   any open state ──(past its window)──▶ expired
//
// THE RULE THE SHAPE EXISTS FOR: `callback_received` is NOT verified. A callback (even a correctly signed one) only says "go and look";
// a session reaches `verified` only from the result the server fetched from the vendor (`EkycService.resolve`). A forged or replayed
// callback therefore verifies nothing.
// A synchronous check (PAN, GSTIN) is born `created` and moves straight to verified | failed in the same request.
// `pending` is kept for the KYC-1a Aadhaar-OTP sessions already in the table (flow 'otp' — retired, D-6); nothing new is born pending.
import { IllegalEkycTransitionError } from './identity.errors';

export const EKYC_SESSION_STATUSES = ['pending', 'created', 'redirected', 'callback_received', 'verified', 'failed', 'expired'] as const;
export type EkycSessionStatus = (typeof EKYC_SESSION_STATUSES)[number];
/** The states in which a vendor check is still open (one per person and document — 0255's uq_ekyc_session_open). */
export const EKYC_OPEN_STATUSES: readonly EkycSessionStatus[] = ['created', 'redirected', 'callback_received'];

/** Max failed attempts on one session before it locks (kept for the legacy OTP rows' record). */
export const EKYC_MAX_ATTEMPTS = 3;

const TRANSITIONS: Readonly<Record<EkycSessionStatus, readonly EkycSessionStatus[]>> = Object.freeze({
  pending:           ['verified', 'failed', 'expired'],              // legacy OTP rows only
  created:           ['redirected', 'verified', 'failed', 'expired'], // verified/failed directly: a synchronous PAN / GSTIN check
  redirected:        ['callback_received', 'verified', 'failed', 'expired'],
  callback_received: ['verified', 'failed', 'expired'],
  verified: [],   // terminal
  failed:   [],   // terminal
  expired:  [],   // terminal
});

export function isTerminalEkyc(s: EkycSessionStatus): boolean {
  return TRANSITIONS[s].length === 0;
}
export function isOpenEkyc(s: EkycSessionStatus): boolean { return EKYC_OPEN_STATUSES.includes(s); }
export function canEkycTransition(from: EkycSessionStatus, to: EkycSessionStatus): boolean {
  return TRANSITIONS[from]?.includes(to) ?? false;
}
export function assertEkycTransition(from: EkycSessionStatus, to: EkycSessionStatus): void {
  if (!canEkycTransition(from, to)) throw new IllegalEkycTransitionError(from, to);
}
