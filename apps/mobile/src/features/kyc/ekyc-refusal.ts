// apps/mobile/src/features/kyc/ekyc-refusal.ts · PC-56 KYC-1a · the server's typed eKYC refusals → the i18n key the Aadhaar
// screen shows. Pure (no React) → unit-tested. Every refusal is named by the server (EKYC_NOT_OFFERED, EKYC_CONSENT_REQUIRED,
// EKYC_DAILY_LIMIT); the app never guesses a reason.
import { SdkError } from '@krishalaya/sdk-js/mobile';

/** The server's typed refusal → the sentence shown (PC-56 KYC-1a). Pure. */
export function ekycErrorKey(e: unknown): string {
  if (e instanceof SdkError) {
    if (e.code === 'EKYC_NOT_OFFERED' || e.code === 'EKYC_FLOW_RETIRED') return 'kycAadhaar.notOffered.title';   // KYC-1b: the OTP flow is retired
    if (e.code === 'EKYC_CONSENT_REQUIRED') return 'kycAadhaar.consent.required';
    if (e.code === 'EKYC_DAILY_LIMIT' || e.status === 429) return 'kycAadhaar.tooMany';
    if (e.isValidation || e.status === 422) return 'kycAadhaar.invalid';
  }
  return 'kycAadhaar.failed';
}
