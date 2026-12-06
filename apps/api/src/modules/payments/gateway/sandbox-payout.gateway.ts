// modules/payments/gateway/sandbox-payout.gateway.ts
// Deterministic money-OUT gateway for tests/local. Default: instant 'success'. Construct with
// mode 'failed' to exercise the failure→reversal path, or 'infra' to simulate an ambiguous
// transport error (caller must keep the payout queued, NOT reverse).
// PC-56 FOLLOW-19 R-1: the read-only status pull is controlled the same way — a constructor argument (one answer for every payout, or a
// function of the reference for a test that needs several). The default is `unknown`, which reconciliation treats as "change nothing".
import { InfraError } from '../../../shared/errors/app-error';
import {
  PayoutGateway, CreatePayoutInput, CreatePayoutResult, PayoutStatusRef, PayoutStatusResult, ProviderPayoutStatus,
} from './payout-gateway.port';

export type SandboxPayoutMode = 'success' | 'failed' | 'infra';
/** A provider status (→ `found`, with the id createPayout would have returned), `not_found`, or `unknown`. */
export type SandboxPayoutStatusMode = ProviderPayoutStatus | 'not_found' | 'unknown';

export class SandboxPayoutGateway implements PayoutGateway {
  readonly providerCode = 'sandbox';
  constructor(
    private readonly mode: SandboxPayoutMode = 'success',
    private readonly statusMode: SandboxPayoutStatusMode | ((ref: PayoutStatusRef) => SandboxPayoutStatusMode) = 'unknown',
  ) {}

  async createPayout(input: CreatePayoutInput): Promise<CreatePayoutResult> {
    if (this.mode === 'infra') throw new InfraError('SANDBOX_PAYOUT_INFRA', 'simulated transport failure', {});
    // PC-56 FOLLOW-20 P-1: the id is made from the provider reference, so getPayoutStatus below rebuilds the same id from the same reference.
    if (this.mode === 'failed') return { gatewayPayoutId: `sbx_payout_${input.providerReference}`, status: 'failed', failureCode: 'account_invalid', failureReason: 'sandbox forced failure' };
    return { gatewayPayoutId: `sbx_payout_${input.providerReference}`, status: 'success' };
  }

  async getPayoutStatus(ref: PayoutStatusRef): Promise<PayoutStatusResult> {
    const m = typeof this.statusMode === 'function' ? this.statusMode(ref) : this.statusMode;
    if (m === 'not_found') return { outcome: 'not_found' };
    if (m === 'unknown') return { outcome: 'unknown', reason: 'sandbox' };
    return { outcome: 'found', gatewayPayoutId: ref.gatewayPayoutId ?? `sbx_payout_${ref.referenceId}`, status: m };
  }
}
