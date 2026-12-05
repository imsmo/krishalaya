// modules/identity/gateway/not-offered-ekyc.provider.ts · PC-56 KYC-1a (E-1) / KYC-1b (D-12) · eKYC IS NOT OFFERED.
//
// Bound whenever no working vendor adapter exists for the configured kind:
//   • `no_provider`       — EKYC_PROVIDER_KIND=none (production's honest default);
//   • `awaiting_contract` — karza / digio: the founder's chosen vendors publish NO public API spec, so their adapters are written only
//                           from the contract documents (D-12). Until then the kind is accepted at boot and every route refuses by name.
// It never calls anything: the service refuses EKYC_NOT_OFFERED before a session, an outbox row or a counter tick exists, and these
// methods refuse the same way if anything reaches them.
import { EkycProvider, StartIdentityCheckResult, IdentityResult, CallbackVerdict, NotOfferedReason } from './ekyc-provider.port';
import { EkycNotOfferedError } from '../domain/identity.errors';

export class NotOfferedEkycProvider implements EkycProvider {
  readonly offered = false;
  readonly paid = false;
  /** `none` for no vendor; the vendor's own code (karza / digio) while its adapter awaits the contract — so the audit names it. */
  constructor(readonly notOfferedReason: NotOfferedReason = 'no_provider', readonly providerCode: string = 'none') {}
  async startIdentityCheck(): Promise<StartIdentityCheckResult> { throw new EkycNotOfferedError(this.notOfferedReason); }
  verifyCallback(): CallbackVerdict { return { ok: false, reason: 'signature' }; }
  async fetchResult(): Promise<IdentityResult> { throw new EkycNotOfferedError(this.notOfferedReason); }
  async verifyPan(): Promise<IdentityResult> { throw new EkycNotOfferedError(this.notOfferedReason); }
  async verifyGstin(): Promise<IdentityResult> { throw new EkycNotOfferedError(this.notOfferedReason); }
}
