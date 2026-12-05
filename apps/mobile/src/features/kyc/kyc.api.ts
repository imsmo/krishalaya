// apps/mobile/src/features/kyc/kyc.api.ts · KYC data layer. Lists the caller's KYC docs + statuses + the doc-type
// catalogue (reads, degrade-never-die) and submits a new doc (idempotent). A submission references an uploaded
// media id (the doc photo, via core/media) — raw doc numbers are NEVER sent (only an optional masked value). The
// eKYC (Aadhaar/PAN provider) flow lives on the SDK too; review/verification is server/admin-only.
import type { KycDocument, KycDocType, EkycStartResult, EkycVerifyResult, BusinessKycStatus, BusinessType } from '@krishalaya/sdk-js/mobile';
import { apiClient } from '../../core/api/client';
import { newId } from '../../core/util/ids';

/** The caller's KYC documents + statuses. Degrades to [] on failure. */
export async function listKyc(status?: string): Promise<KycDocument[]> {
  try { return await apiClient().kyc.list(status); }
  catch { return []; }
}

/** The caller's KYC documents — the name the worker Documents (screen 133) and PMSBY-enrol screens import. TSC-1: those
 * two screens imported `myDocuments` from here, where it did not exist, so the call threw and both screens hung on
 * their loading state. Same read as listKyc() (and profile.api's myDocuments); degrades to []. */
export async function myDocuments(): Promise<KycDocument[]> {
  return listKyc();
}

/** The seeded KYC document-type catalogue (id + code + localized name) to enumerate uploadable docs (screen 133).
 * Degrades to [] so the Documents section simply shows nothing rather than crashing. */
export async function kycDocTypes(): Promise<KycDocType[]> {
  try { return await apiClient().kyc.docTypes(); }
  catch { return []; }
}

/** Submit a KYC document (docTypeId + uploaded mediaId). Idempotent. Throws on a real client/validation error. */
export async function submitKyc(input: { docTypeId: string; mediaId: string; roleId?: string; docNoMasked?: string }): Promise<{ id: string }> {
  return apiClient().kyc.submit(input, newId());
}

/** PC-56 KYC-1b (D-6): Aadhaar is checked ONLY through DigiLocker — no Aadhaar number and no OTP pass through the app; the server
 * returns the vendor's consent URL and then fetches the result itself. The in-app DigiLocker hand-off (open the URL, come back,
 * `completeAadhaarEkyc`) is NOT built yet (K1-B21): until it is, screens 72/73 show "not offered" whatever the `kyc_ekyc` flag says,
 * and collect nothing. */
export const DIGILOCKER_IN_APP_BUILT = false;

/** Begin an Aadhaar check (DigiLocker-shaped): sends the document type only. Idempotent (Law 3). Needs the KYC consent first. */
export async function startAadhaarEkyc(): Promise<EkycStartResult> {
  return apiClient().kyc.startEkyc({ docType: 'aadhaar' }, newId());
}

/** The consent purpose an identity check runs under (0254). Granted on screen 72 BEFORE the number is sent. */
export const KYC_CONSENT_PURPOSE = 'kyc_identity_verification';

/** Back from DigiLocker: ask the server to fetch the result itself (no OTP is sent — there is none through the app). */
export async function completeAadhaarEkyc(sessionId: string): Promise<EkycVerifyResult> {
  return apiClient().kyc.completeEkyc(sessionId);
}

// --- Business KYC (screen 133, P0-5). The RAW gstin/pan are sent ONCE on submit; the server masks them and only
// ever returns masked values. Degrade-never-die read; submit throws on a real validation error so the screen shows it. ---
const EMPTY_BUSINESS_KYC: BusinessKycStatus = { status: 'none', businessType: null, legalName: null, gstinMasked: null, panMasked: null, docMediaIds: [], rejectReason: null, reviewedAt: null, submittedAt: null };
/** The caller's OWN business-KYC status (masked). Degrades to a `status:'none'` shell so the form starts empty. */
export async function businessKycStatus(): Promise<BusinessKycStatus> {
  try { return await apiClient().kyc.businessStatus(); } catch { return EMPTY_BUSINESS_KYC; }
}
/** Submit (or re-submit) the caller's business-KYC profile. Server validates + masks GSTIN/PAN; throws on error. */
export async function submitBusinessKyc(input: { businessType: BusinessType; legalName: string; pan: string; gstin?: string; docMediaIds?: string[] }): Promise<BusinessKycStatus> {
  return apiClient().kyc.submitBusiness(input);
}
