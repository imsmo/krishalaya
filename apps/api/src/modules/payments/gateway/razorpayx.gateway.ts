// modules/payments/gateway/razorpayx.gateway.ts
// RazorpayX adapter for money-OUT. The create-payout call is resilience-wrapped (timeout +
// circuit-breaker; money: NO auto-retry without the idempotency key, NO fallback). A transport
// failure throws InfraError (caller keeps the payout queued + retries — RazorpayX dedups on the
// provider reference = payouts.id, sent as the idempotency header; PC-56 FOLLOW-20 P-1). A definitive PSP rejection is returned as status:'failed' (safe to reverse).
import { ResilienceService } from '../../../core/resilience/resilience.service';
import { InfraError } from '../../../shared/errors/app-error';
import { minorToProviderNumber } from '../../../shared/utils/money';
import { PayoutGateway, CreatePayoutInput, CreatePayoutResult, PayoutStatusRef, PayoutStatusResult } from './payout-gateway.port';
import { payoutStatusFromEntity, payoutStatusFromList } from '../domain/payout-recon';

const DEP = 'razorpayx';
/** PC-56 FOLLOW-19 R-1: the status pull has its OWN circuit, so a burst of failed reads can never open the breaker that guards a send. */
export const RAZORPAYX_STATUS_DEP = 'razorpayx_status';

export interface RazorpayXConfig { keyId: string; keySecret: string; accountNumber: string; baseUrl?: string; }

export class RazorpayXGateway implements PayoutGateway {
  readonly providerCode = 'razorpayx';
  constructor(private readonly cfg: RazorpayXConfig, private readonly resilience: ResilienceService) {}

  async createPayout(input: CreatePayoutInput): Promise<CreatePayoutResult> {
    // FOLLOW-4 M-1: checked BEFORE resilience.run. A refusal throws inside the executor's tx, so the payout stays as it was
    // (nothing sent, nothing reversed) — never a 400 'failed' from the PSP for an amount we should not have sent.
    const amount = minorToProviderNumber(input.amountMinor, { nonNegative: true });
    return this.resilience.run(DEP, async () => {
      const res = await fetch(`${this.cfg.baseUrl ?? 'https://api.razorpay.com'}/v1/payouts`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          // PC-56 FOLLOW-20 P-1: the header and `reference_id` carry the SAME provider reference (payouts.id, 36 characters).
          'x-payout-idempotency': input.providerReference,     // RazorpayX idempotency header (documented: 4–36 characters)
          authorization: 'Basic ' + Buffer.from(`${this.cfg.keyId}:${this.cfg.keySecret}`).toString('base64'),
        },
        body: JSON.stringify({
          account_number: this.cfg.accountNumber, fund_account_id: input.fundAccountRef,
          amount, currency: input.currencyCode, mode: 'IMPS',
          purpose: input.purpose ?? 'payout', queue_if_low_balance: true,
          reference_id: input.providerReference,               // documented: at most 40 characters
          // PC-56 FOLLOW-20 P-2: exactly the two keys the payout webhook needs (`parse` reads notes.tenant_id). Nothing else, ever.
          notes: { tenant_id: input.tenantId, payout_id: input.payoutId },
        }),
      });
      const body = (await res.json().catch(() => ({}))) as any;
      if (res.status === 400 || res.status === 422) {
        // definitive rejection (bad account, etc.) → safe to reverse
        return { gatewayPayoutId: body?.id ?? '', status: 'failed', failureCode: body?.error?.code ?? 'rejected', failureReason: body?.error?.description ?? 'rejected by gateway' };
      }
      if (!res.ok) throw new InfraError('RAZORPAYX_PAYOUT_FAILED', `RazorpayX payout failed (${res.status})`, { status: res.status }); // ambiguous → retry, never reverse
      // RazorpayX disburses asynchronously; the terminal state arrives via the payout webhook.
      return { gatewayPayoutId: body.id, status: 'processing' };
    }, { money: true });
  }

  /** PC-56 FOLLOW-19 R-1 · READ ONLY (GET; never a POST, never a retry: `money: true`, no fallback).
   *    • with our gateway id: `GET /v1/payouts/{id}` — the entity must carry that id AND the reference we sent;
   *    • without one (the create threw): `GET /v1/payouts?account_number=…&reference_id=…` — an EMPTY collection is `not_found`, exactly
   *      one item carrying our reference is `found`, anything else is `unknown`.
   *  Any non-2xx, timeout, open circuit, parse failure or undocumented status is `unknown`. It never throws. */
  async getPayoutStatus(ref: PayoutStatusRef): Promise<PayoutStatusResult> {
    const base = this.cfg.baseUrl ?? 'https://api.razorpay.com';
    const url = ref.gatewayPayoutId
      ? `${base}/v1/payouts/${encodeURIComponent(ref.gatewayPayoutId)}`
      : `${base}/v1/payouts?${new URLSearchParams({ account_number: this.cfg.accountNumber, reference_id: ref.referenceId }).toString()}`;
    try {
      return await this.resilience.run(RAZORPAYX_STATUS_DEP, async () => {
        const res = await fetch(url, {
          method: 'GET',
          headers: { authorization: 'Basic ' + Buffer.from(`${this.cfg.keyId}:${this.cfg.keySecret}`).toString('base64') },
        });
        if (!res.ok) {
          if (res.status >= 500) throw new InfraError('RAZORPAYX_STATUS_FAILED', `RazorpayX payout status failed (${res.status})`, { status: res.status });
          return { outcome: 'unknown', reason: `http_${res.status}` } as PayoutStatusResult;
        }
        let body: unknown;
        try { body = await res.json(); } catch { return { outcome: 'unknown', reason: 'parse' } as PayoutStatusResult; }
        return ref.gatewayPayoutId
          ? payoutStatusFromEntity(body, { gatewayPayoutId: ref.gatewayPayoutId, referenceId: ref.referenceId })
          : payoutStatusFromList(body, ref.referenceId);
      }, { money: true });
    } catch (e) {
      const status = (e as { details?: { status?: number } })?.details?.status;
      return { outcome: 'unknown', reason: typeof status === 'number' ? `http_${status}` : 'transport' };
    }
  }
}
