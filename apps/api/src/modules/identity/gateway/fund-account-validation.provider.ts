// modules/identity/gateway/fund-account-validation.provider.ts · binds FUND_ACCOUNT_VALIDATOR by config (PC-56 KYC-1b).
// BANK_VAULT_KIND='sandbox' (dev/test only) → SandboxFundAccountValidator; 'razorpayx' → the documented RazorpayX FAV adapter, which
// debits the platform's SOURCE account (RAZORPAYX_ACCOUNT_NUMBER — boot-enforced in production with the webhook secret, E-6).
import { Provider } from '@nestjs/common';
import { AppConfig } from '../../../core/config/app-config';
import { ResilienceService } from '../../../core/resilience/resilience.service';
import { FUND_ACCOUNT_VALIDATOR } from './fund-account-validation.port';
import { SandboxFundAccountValidator } from './sandbox-fund-account-validation.adapter';
import { RazorpayXFundAccountValidator } from './razorpayx-fund-account-validation.adapter';

export const fundAccountValidatorProvider: Provider = {
  provide: FUND_ACCOUNT_VALIDATOR,
  inject: [AppConfig, ResilienceService],
  useFactory: (config: AppConfig, resilience: ResilienceService) => {
    const v = config.bankVault;
    if (v.kind === 'sandbox') return new SandboxFundAccountValidator(config.nodeEnv === 'production');
    return new RazorpayXFundAccountValidator({ keyId: v.keyId, keySecret: v.keySecret, sourceAccountNumber: v.accountNumber, baseUrl: v.baseUrl }, resilience);
  },
};
