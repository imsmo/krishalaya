// modules/identity/gateway/razorpayx-fund-account-validation.adapter.ts · PC-56 KYC-1b (E-3) · RazorpayX Fund Account Validation.
// Exactly the documented request (see fund-account-validation.port.ts): Basic auth, the PLATFORM's source account number, the fund
// account id, the amount in paise, INR, notes. `core/resilience`-wrapped: the POST is NEVER retried (no documented idempotency header —
// a blind retry could deposit twice; our own (account, day) key makes a repeat return the stored check instead), the GET may retry once.
// Failures degrade to a typed error; the body is never logged (it carries the registered name).
import { ResilienceService } from '../../../core/resilience/resilience.service';
import { InfraError } from '../../../shared/errors/app-error';
import { FundAccountValidator, RequestValidationInput, FavResult, mapFavEntity } from './fund-account-validation.port';

export const RAZORPAYX_FAV_DEP = 'razorpayx_fund_account_validation';
export interface RazorpayXFavConfig { keyId: string; keySecret: string; sourceAccountNumber: string; baseUrl?: string; timeoutMs?: number }

export class FundAccountValidationError extends InfraError {
  constructor(reason: string, readonly definitive = false) { super('BANK_VALIDATION_VENDOR_FAILED', `bank check could not be requested (${reason})`, { reason }); }
}

export class RazorpayXFundAccountValidator implements FundAccountValidator {
  readonly providerCode = 'razorpayx';
  constructor(private readonly cfg: RazorpayXFavConfig, private readonly resilience: ResilienceService) {
    this.resilience.configure(RAZORPAYX_FAV_DEP, { timeoutMs: cfg.timeoutMs ?? 8000, retries: 0 });
  }
  private auth(): string { return 'Basic ' + Buffer.from(`${this.cfg.keyId}:${this.cfg.keySecret}`).toString('base64'); }
  private base(): string { return (this.cfg.baseUrl ?? 'https://api.razorpay.com').replace(/\/$/, ''); }

  async requestValidation(input: RequestValidationInput): Promise<FavResult> {
    return this.resilience.run(RAZORPAYX_FAV_DEP, async () => {
      const res = await fetch(`${this.base()}/v1/fund_accounts/validations`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: this.auth() },
        body: JSON.stringify({
          account_number: this.cfg.sourceAccountNumber,
          fund_account: { id: input.fundAccountId },
          amount: input.amountPaise,
          currency: 'INR',
          notes: { kv_validation_id: input.validationId, kv_tenant_id: input.tenantId },
        }),
      });
      const body = (await res.json().catch(() => ({}))) as unknown;
      if (res.status === 400 || res.status === 422) throw new FundAccountValidationError(`rejected_${res.status}`, true);
      if (!res.ok) throw new FundAccountValidationError(`http_${res.status}`);
      const r = mapFavEntity(body);
      if (!r) throw new FundAccountValidationError('unreadable_answer');
      return r;
    }, { money: true, retries: 0 });
  }

  async fetchValidation(favId: string): Promise<FavResult> {
    return this.resilience.run(RAZORPAYX_FAV_DEP, async () => {
      const res = await fetch(`${this.base()}/v1/fund_accounts/validations/${encodeURIComponent(favId)}`, { method: 'GET', headers: { authorization: this.auth() } });
      const body = (await res.json().catch(() => ({}))) as unknown;
      if (!res.ok) throw new FundAccountValidationError(`http_${res.status}`);
      const r = mapFavEntity(body);
      if (!r) throw new FundAccountValidationError('unreadable_answer');
      return r;
    }, { retries: 1 });
  }
}
