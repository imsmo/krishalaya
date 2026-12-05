// modules/identity/gateway/fake-vendor.adapter.ts · PC-56 KYC-1b (E-2) · THE FAKE VENDOR ADAPTER — DEV / TEST ONLY.
//
// **NO REAL VENDOR SPEAKS THIS PROTOCOL.** It is a deliberately made-up HTTP contract (`/fake-vendor/v1/*`, HMAC-signed callbacks) that
// exists so the vendor-neutral port, the service, the callback route and the conformance kit run end to end against a stub server on
// 127.0.0.1 — exactly as the Karza / Digio adapter will, once the founder's contract documents say what THEIR endpoints are (D-12).
// It is bound only for EKYC_PROVIDER_KIND=fake outside production; assertProductionSecurity refuses the kind in production.
//
// The made-up contract:
//   POST {base}/fake-vendor/v1/sessions   {reference, purpose, state, name}  → {session_ref, redirect_url}
//   GET  {base}/fake-vendor/v1/sessions/:ref                                → {status, id_last4, name, valid_at, … whatever else}
//   POST {base}/fake-vendor/v1/pan        {pan, name}                       → {status, pan_last4, name, name_match, request_id}
//   POST {base}/fake-vendor/v1/gstin      {gstin}                           → {status, gstin_last4, legal_name, request_id}
//   callback: POST to us, body {session_ref, event}, header x-fake-signature = hex HMAC-SHA256(callbackSecret, raw body)
//   every call carries `x-api-key`.
// Like any adapter: resilience-wrapped (timeout, breaker; a start is never retried), typed 503 on failure, the response mapped through
// `pickIdentityResult` (anything else in the vendor's JSON — photo, address, date of birth, XML — never leaves this file), nothing logged.
import { ResilienceService } from '../../../core/resilience/resilience.service';
import { EkycProviderError } from '../domain/identity.errors';
import {
  EkycProvider, StartIdentityCheckInput, StartIdentityCheckResult, IdentityResult, CallbackVerdict, pickIdentityResult, IdentityDocKind,
} from './ekyc-provider.port';
import { hmacHex, sameHex } from './sandbox-ekyc.provider';

export const FAKE_VENDOR_DEP = 'ekyc_vendor_fake';
export interface FakeVendorConfig { baseUrl: string; apiKey: string; callbackSecret: string; timeoutMs?: number }

export class FakeVendorAdapter implements EkycProvider {
  readonly providerCode = 'fake';
  readonly offered = true;
  readonly paid: boolean;
  constructor(private readonly cfg: FakeVendorConfig, private readonly resilience: ResilienceService, opts: { paid?: boolean } = {}) {
    this.paid = opts.paid ?? false;
    this.resilience.configure(FAKE_VENDOR_DEP, { timeoutMs: cfg.timeoutMs ?? 4000, retries: 0, circuit: { failureThreshold: 50, resetMs: 1000, halfOpenMax: 5 } });
  }

  private async call(method: 'GET' | 'POST', path: string, body?: unknown): Promise<Record<string, unknown>> {
    try {
      return await this.resilience.run(FAKE_VENDOR_DEP, async () => {
        const res = await fetch(`${this.cfg.baseUrl.replace(/\/$/, '')}${path}`, {
          method, headers: { 'content-type': 'application/json', 'x-api-key': this.cfg.apiKey },
          body: body === undefined ? undefined : JSON.stringify(body),
        });
        const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
        if (!res.ok) throw new EkycProviderError(`identity vendor answered ${res.status}`);
        return json;
      }, { retries: 0 });
    } catch (e) {
      if (e instanceof EkycProviderError) throw e;
      // timeout / breaker open / transport — degrade with a typed 503; the message names no person
      throw new EkycProviderError('identity vendor unavailable');
    }
  }

  async startIdentityCheck(input: StartIdentityCheckInput): Promise<StartIdentityCheckResult> {
    const r = await this.call('POST', '/fake-vendor/v1/sessions', { reference: input.subject.reference, purpose: input.purpose, state: input.state, name: input.subject.fullName });
    if (typeof r.session_ref !== 'string' || typeof r.redirect_url !== 'string') throw new EkycProviderError('identity vendor gave no session');
    return { sessionRef: r.session_ref, redirectUrl: r.redirect_url };
  }

  verifyCallback(input: { rawBody: string; headers: Record<string, string | undefined> }): CallbackVerdict {
    if (!sameHex(hmacHex(this.cfg.callbackSecret, input.rawBody), input.headers['x-fake-signature'])) return { ok: false, reason: 'signature' };
    try {
      const b = JSON.parse(input.rawBody) as { session_ref?: unknown };
      // ONLY the reference is taken from a callback — whatever verdict it carries is ignored by construction
      return typeof b.session_ref === 'string' && /^[A-Za-z0-9_\-]{1,120}$/.test(b.session_ref) ? { ok: true, hint: { sessionRef: b.session_ref } } : { ok: false, reason: 'unparseable' };
    } catch { return { ok: false, reason: 'unparseable' }; }
  }

  private map(r: Record<string, unknown>, docType: IdentityDocKind, last4Key: string, nameKey: string): IdentityResult {
    return pickIdentityResult({
      status: r.status, docType, last4: r[last4Key], nameOnRecord: r[nameKey], nameMatch: r.name_match, validAt: r.valid_at,
      vendorRef: r.request_id ?? r.session_ref, failureReason: r.reason,
    });
  }

  async fetchResult(sessionRef: string): Promise<IdentityResult> {
    return this.map(await this.call('GET', `/fake-vendor/v1/sessions/${encodeURIComponent(sessionRef)}`), 'aadhaar_digilocker', 'id_last4', 'name');
  }
  async verifyPan(input: { pan: string; fullName: string | null }): Promise<IdentityResult> {
    return this.map(await this.call('POST', '/fake-vendor/v1/pan', { pan: input.pan, name: input.fullName }), 'pan', 'pan_last4', 'name');
  }
  async verifyGstin(input: { gstin: string }): Promise<IdentityResult> {
    return this.map(await this.call('POST', '/fake-vendor/v1/gstin', { gstin: input.gstin }), 'gstin', 'gstin_last4', 'legal_name');
  }
}
