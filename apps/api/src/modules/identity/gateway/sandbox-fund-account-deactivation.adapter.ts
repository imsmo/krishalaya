// modules/identity/gateway/sandbox-fund-account-deactivation.adapter.ts · PC-56 KYC-1c (D-18) · DEV/TEST ONLY (BANK_VAULT_KIND=sandbox,
// refused at boot in production). A sandbox vault has no provider to forget anything at — and sandbox refs (`fa_sandbox_…`) are never
// queued (0256 queues only RazorpayX-shaped ids). Should a row reach it anyway it is NOT reported done: it stays pending, by name.
import { DeactivationOutcome, FundAccountDeactivator } from './fund-account-deactivation.port';

export class SandboxFundAccountDeactivator implements FundAccountDeactivator {
  readonly providerCode = 'sandbox';
  async deactivate(): Promise<DeactivationOutcome> { return { kind: 'retry', code: 'provider_not_configured' }; }
}
