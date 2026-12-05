// modules/identity/gateway/razorpayx-fund-account-deactivation.adapter.ts · PC-56 KYC-1c (D-18) · PATCH /v1/fund_accounts/:id
// { "active": false } — exactly the documented call (see fund-account-deactivation.port.ts). `core/resilience`-wrapped (timeout,
// breaker). Setting `active:false` is idempotent, so one retry is safe. Every failure DEGRADES to an outcome (`retry` with a code) —
// it never throws into the job; the body and the id are never logged.
import { ResilienceService } from '../../../core/resilience/resilience.service';
import { DeactivationOutcome, FundAccountDeactivator, mapDeactivationResponse } from './fund-account-deactivation.port';

export const RAZORPAYX_FA_DEACTIVATE_DEP = 'razorpayx_fund_account_deactivate';
export interface RazorpayXDeactivationConfig { keyId: string; keySecret: string; baseUrl?: string; timeoutMs?: number }

class Answer extends Error { constructor(readonly outcome: DeactivationOutcome) { super('answer'); } }

export class RazorpayXFundAccountDeactivator implements FundAccountDeactivator {
  readonly providerCode = 'razorpayx';
  constructor(private readonly cfg: RazorpayXDeactivationConfig, private readonly resilience: ResilienceService) {
    this.resilience.configure(RAZORPAYX_FA_DEACTIVATE_DEP, { timeoutMs: cfg.timeoutMs ?? 8000, retries: 1 });
  }
  private auth(): string { return 'Basic ' + Buffer.from(`${this.cfg.keyId}:${this.cfg.keySecret}`).toString('base64'); }
  private base(): string { return (this.cfg.baseUrl ?? 'https://api.razorpay.com').replace(/\/$/, ''); }

  async deactivate(fundAccountId: string): Promise<DeactivationOutcome> {
    try {
      return await this.resilience.run(RAZORPAYX_FA_DEACTIVATE_DEP, async () => {
        const res = await fetch(`${this.base()}/v1/fund_accounts/${encodeURIComponent(fundAccountId)}`, {
          method: 'PATCH',
          headers: { 'content-type': 'application/json', authorization: this.auth() },
          body: JSON.stringify({ active: false }),
        });
        const body = (await res.json().catch(() => ({}))) as unknown;
        const out = mapDeactivationResponse(res.status, body);
        // a retryable answer is thrown so the resilience layer counts it (breaker) and may retry once; a definitive one returns
        if (out.kind === 'retry') throw new Answer(out);
        return out;
      }, { retries: 1, retryable: () => true });   // PATCH active:false is idempotent
    } catch (e) {
      if (e instanceof Answer) return e.outcome;
      return { kind: 'retry', code: 'provider_unreachable' };
    }
  }
}
