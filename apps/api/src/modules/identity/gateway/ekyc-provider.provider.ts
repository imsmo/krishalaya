// modules/identity/gateway/ekyc-provider.provider.ts · binds EKYC_PROVIDER by config.
// EKYC_PROVIDER_KIND='sandbox' outside production (dev/test only — accepts a fixed OTP) → SandboxEkycProvider. EVERYTHING ELSE binds
// NotOfferedEkycProvider (PC-56 KYC-1a E-1): `none` (production until KYC-1b), and any kind this build has no vendor adapter for —
// a kind is never bound to a fake. assertProductionSecurity refuses to boot in production with `sandbox` or an unknown kind, so the
// sandbox can only ever run in dev/test. KYC-1b adds the vendor's own adapter (with its own providerCode) here.
import { Provider } from '@nestjs/common';
import { AppConfig } from '../../../core/config/app-config';
import { EKYC_PROVIDER, EkycProvider } from './ekyc-provider.port';
import { SandboxEkycProvider } from './sandbox-ekyc.provider';
import { NotOfferedEkycProvider } from './not-offered-ekyc.provider';

export function bindEkycProvider(config: Pick<AppConfig, 'ekyc'> & { isProd?: boolean }): EkycProvider {
  if (config.ekyc.kind === 'sandbox' && config.isProd !== true) return new SandboxEkycProvider();
  return new NotOfferedEkycProvider();
}

export const ekycProviderProvider: Provider = {
  provide: EKYC_PROVIDER,
  inject: [AppConfig],
  useFactory: (config: AppConfig) => bindEkycProvider(config),
};
