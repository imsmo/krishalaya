// modules/identity/gateway/not-offered-ekyc.provider.ts · PC-56 KYC-1a (E-1, survey F-1/F-4) · eKYC IS NOT OFFERED.
//
// Bound whenever no vendor adapter exists for the configured kind — `EKYC_PROVIDER_KIND=none` in production until KYC-1b, and any kind
// this build has no adapter for. It never calls anything: the service refuses EKYC_NOT_OFFERED before a session, an outbox row or a
// provider call exists, and these two methods refuse the same way if anything reaches them. (Before KYC-1a every non-sandbox kind
// bound a generic HTTP adapter that posted to an invented `/v1/ekyc/*` contract no vendor speaks, recorded as provider 'http'.)
import { EkycProvider, EkycStartResult, EkycVerifyResult } from './ekyc-provider.port';
import { EkycNotOfferedError } from '../domain/identity.errors';

export class NotOfferedEkycProvider implements EkycProvider {
  readonly providerCode = 'none';
  readonly offered = false;
  readonly paid = false;
  async start(): Promise<EkycStartResult> { throw new EkycNotOfferedError('no_provider'); }
  async verify(): Promise<EkycVerifyResult> { throw new EkycNotOfferedError('no_provider'); }
}
