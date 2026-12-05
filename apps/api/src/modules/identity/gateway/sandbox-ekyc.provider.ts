// modules/identity/gateway/sandbox-ekyc.provider.ts
// Deterministic IN-PROCESS dev/test identity provider. Bound ONLY when EKYC_PROVIDER_KIND='sandbox' AND not production (the binding and
// assertProductionSecurity both forbid it in prod — the dev path must NEVER ship). PC-56 KYC-1b: it speaks the reshaped port — a
// DigiLocker-shaped start (a redirect URL that goes nowhere: `https://sandbox.invalid/…`), a signed callback HINT, and a fetch that
// answers verified with SYNTHETIC values (last four `0019`, the name the server passed at start). It is free (no price setting needed),
// stores nothing outside this process, and never logs anything about a person.
import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import {
  EkycProvider, StartIdentityCheckInput, StartIdentityCheckResult, IdentityResult, CallbackVerdict, pickIdentityResult,
} from './ekyc-provider.port';

/** The sandbox's callback secret (dev/test only; the sandbox never runs in production). */
export const SANDBOX_CALLBACK_SECRET = 'sandbox-identity-callback-secret';
export const SANDBOX_LAST4 = '0019';

export function hmacHex(secret: string, raw: string): string { return createHmac('sha256', secret).update(raw).digest('hex'); }
export function sameHex(expected: string, got: string | undefined): boolean {
  const a = Buffer.from(expected); const b = Buffer.from(got ?? '');
  return a.length === b.length && timingSafeEqual(a, b);
}

export class SandboxEkycProvider implements EkycProvider {
  readonly providerCode = 'sandbox';
  readonly offered = true;
  readonly paid = false;
  /** sessionRef → the name the server passed (so a fetch can "match" it) and whether the person "consented" at the vendor. */
  private readonly sessions = new Map<string, { fullName: string | null; outcome: 'verified' | 'failed' }>();

  /** Test hook: make the next fetch of `sessionRef` fail (the person declined at DigiLocker). */
  failNext(sessionRef: string): void { const s = this.sessions.get(sessionRef); if (s) s.outcome = 'failed'; }
  /** Sign a callback body the way this sandbox expects (header `x-sandbox-signature`). */
  signCallback(raw: string): string { return hmacHex(SANDBOX_CALLBACK_SECRET, raw); }

  async startIdentityCheck(input: StartIdentityCheckInput): Promise<StartIdentityCheckResult> {
    const sessionRef = `sbx_${randomUUID().replace(/-/g, '')}`;
    this.sessions.set(sessionRef, { fullName: input.subject.fullName, outcome: 'verified' });
    return { sessionRef, redirectUrl: `https://sandbox.invalid/digilocker?session=${sessionRef}&state=${encodeURIComponent(input.state)}` };
  }

  verifyCallback(input: { rawBody: string; headers: Record<string, string | undefined> }): CallbackVerdict {
    if (!sameHex(this.signCallback(input.rawBody), input.headers['x-sandbox-signature'])) return { ok: false, reason: 'signature' };
    try {
      const b = JSON.parse(input.rawBody) as { session_ref?: unknown };
      return typeof b.session_ref === 'string' && b.session_ref.length > 0 ? { ok: true, hint: { sessionRef: b.session_ref } } : { ok: false, reason: 'unparseable' };
    } catch { return { ok: false, reason: 'unparseable' }; }
  }

  async fetchResult(sessionRef: string): Promise<IdentityResult> {
    const s = this.sessions.get(sessionRef);
    if (!s) return pickIdentityResult({ status: 'failed', docType: 'aadhaar_digilocker', failureReason: 'unknown_session' });
    if (s.outcome === 'failed') return pickIdentityResult({ status: 'failed', docType: 'aadhaar_digilocker', failureReason: 'declined' });
    return pickIdentityResult({ status: 'verified', docType: 'aadhaar_digilocker', last4: SANDBOX_LAST4, nameOnRecord: s.fullName, nameMatch: s.fullName ? true : null, validAt: new Date().toISOString(), vendorRef: sessionRef });
  }

  async verifyPan(input: { pan: string; fullName: string | null }): Promise<IdentityResult> {
    return pickIdentityResult({ status: 'verified', docType: 'pan', last4: input.pan.slice(-4), nameOnRecord: input.fullName, nameMatch: input.fullName ? true : null, validAt: new Date().toISOString(), vendorRef: `sbx_pan_${randomUUID().slice(0, 8)}` });
  }

  async verifyGstin(input: { gstin: string }): Promise<IdentityResult> {
    return pickIdentityResult({ status: 'verified', docType: 'gstin', last4: input.gstin.slice(-4), nameOnRecord: null, nameMatch: null, validAt: new Date().toISOString(), vendorRef: `sbx_gst_${randomUUID().slice(0, 8)}` });
  }
}
