// modules/identity/gateway/ekyc-provider.provider.ts · binds EKYC_PROVIDER by config (PC-56 KYC-1b, E-2).
//   sandbox (not production)  → SandboxEkycProvider (in-process, dev/test);
//   fake    (not production)  → FakeVendorAdapter over HTTP (dev/test stub; needs EKYC_PROVIDER_URL + key + callback secret);
//   karza / digio             → NotOfferedEkycProvider('awaiting_contract', <kind>) — NO endpoints exist until the contract (D-12);
//   none, and anything else   → NotOfferedEkycProvider('no_provider').
// A kind is never bound to a fake in production: assertProductionSecurity refuses sandbox, fake and any unregistered kind at boot.
import { Provider } from '@nestjs/common';
import { AppConfig } from '../../../core/config/app-config';
import { ResilienceService } from '../../../core/resilience/resilience.service';
import { EKYC_PROVIDER, EkycProvider } from './ekyc-provider.port';
import { SandboxEkycProvider } from './sandbox-ekyc.provider';
import { NotOfferedEkycProvider } from './not-offered-ekyc.provider';
import { FakeVendorAdapter } from './fake-vendor.adapter';
import { ekycKindEntry } from './ekyc-vendor.registry';

export function bindEkycProvider(
  config: { ekyc: { kind: string; baseUrl: string; apiKey: string; callbackSecret?: string } } & { isProd?: boolean },
  resilience?: ResilienceService,
): EkycProvider {
  const kind = config.ekyc.kind.toLowerCase();
  const entry = ekycKindEntry(kind);
  if (config.isProd !== true) {
    if (kind === 'sandbox') return new SandboxEkycProvider();
    if (kind === 'fake' && resilience && config.ekyc.baseUrl && config.ekyc.apiKey && config.ekyc.callbackSecret) {
      return new FakeVendorAdapter({ baseUrl: config.ekyc.baseUrl, apiKey: config.ekyc.apiKey, callbackSecret: config.ekyc.callbackSecret }, resilience);
    }
  }
  if (entry?.status === 'awaiting_contract') return new NotOfferedEkycProvider('awaiting_contract', entry.kind);
  return new NotOfferedEkycProvider('no_provider');
}

export const ekycProviderProvider: Provider = {
  provide: EKYC_PROVIDER,
  inject: [AppConfig, ResilienceService],
  useFactory: (config: AppConfig, resilience: ResilienceService) => bindEkycProvider(config, resilience),
};
