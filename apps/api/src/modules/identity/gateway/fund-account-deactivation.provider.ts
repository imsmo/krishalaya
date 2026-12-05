// modules/identity/gateway/fund-account-deactivation.provider.ts · binds FUND_ACCOUNT_DEACTIVATOR by config (PC-56 KYC-1c, D-18), the
// same switch as the tokeniser and the ₹1 check: BANK_VAULT_KIND='razorpayx' → the documented PATCH; 'sandbox' → nothing to call.
import { Provider } from '@nestjs/common';
import { AppConfig } from '../../../core/config/app-config';
import { ResilienceService } from '../../../core/resilience/resilience.service';
import { FUND_ACCOUNT_DEACTIVATOR } from './fund-account-deactivation.port';
import { SandboxFundAccountDeactivator } from './sandbox-fund-account-deactivation.adapter';
import { RazorpayXFundAccountDeactivator } from './razorpayx-fund-account-deactivation.adapter';

export const fundAccountDeactivatorProvider: Provider = {
  provide: FUND_ACCOUNT_DEACTIVATOR,
  inject: [AppConfig, ResilienceService],
  useFactory: (config: AppConfig, resilience: ResilienceService) => {
    const v = config.bankVault;
    if (v.kind === 'sandbox') return new SandboxFundAccountDeactivator();
    return new RazorpayXFundAccountDeactivator({ keyId: v.keyId, keySecret: v.keySecret, baseUrl: v.baseUrl }, resilience);
  },
};
