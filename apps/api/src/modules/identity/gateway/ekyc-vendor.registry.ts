// modules/identity/gateway/ekyc-vendor.registry.ts · PC-56 KYC-1b (E-2, founder D-1 / D-12) · THE IDENTITY VENDORS THIS BUILD KNOWS, BY NAME.
//
// Production binds ONLY a kind registered here (EKYC_PROVIDER_KIND); assertProductionSecurity refuses any other at boot.
//   none   — eKYC not offered (no URL, no key).
//   karza  — Karza (Perfios), the recorded choice (D-1). AWAITING CONTRACT: Karza publishes no public API spec (docs.karza.in does not
//            resolve), so NO endpoint is written. The kind binds the honest refusal EKYC_NOT_OFFERED {reason: awaiting_contract}.
//   digio  — Digio, the fallback (D-1). AWAITING CONTRACT, the same way.
//   sandbox / fake — dev and test only (in-process sandbox; the FAKE vendor over HTTP against a stub on 127.0.0.1). Refused in production.
// When the contract arrives, the vendor's adapter is written from it, must pass `__tests__/ekyc-adapter.conformance.ts` against a stub
// speaking the documented protocol, and its entry here moves from `awaiting_contract` to `adapter`.
export type EkycKindStatus = 'not_offered' | 'awaiting_contract' | 'dev_only';
export interface EkycKindEntry { kind: string; status: EkycKindStatus; production: boolean; needsUrlAndKey: boolean; note: string }

export const EKYC_VENDOR_REGISTRY: Readonly<Record<string, EkycKindEntry>> = Object.freeze({
  none:    { kind: 'none', status: 'not_offered', production: true, needsUrlAndKey: false, note: 'eKYC not offered' },
  karza:   { kind: 'karza', status: 'awaiting_contract', production: true, needsUrlAndKey: true, note: 'adapter awaits the Karza (Perfios) contract documents' },
  digio:   { kind: 'digio', status: 'awaiting_contract', production: true, needsUrlAndKey: true, note: 'adapter awaits the Digio contract documents' },
  sandbox: { kind: 'sandbox', status: 'dev_only', production: false, needsUrlAndKey: false, note: 'in-process sandbox (dev/test)' },
  fake:    { kind: 'fake', status: 'dev_only', production: false, needsUrlAndKey: true, note: 'the made-up FAKE vendor over HTTP (dev/test stub)' },
});

/** The kinds production may boot with. */
export const PRODUCTION_EKYC_KIND_NAMES: readonly string[] = Object.values(EKYC_VENDOR_REGISTRY).filter((e) => e.production).map((e) => e.kind);
export function ekycKindEntry(kind: string): EkycKindEntry | null { return EKYC_VENDOR_REGISTRY[kind.toLowerCase()] ?? null; }
