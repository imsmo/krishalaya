// apps/mobile/src/features/kyc/kyc.api.ts · KYC data layer. Lists the caller's KYC docs + statuses + the doc-type
// catalogue (reads, degrade-never-die) and submits a new doc (idempotent). A submission references an uploaded
// media id (the doc photo, via core/media) — raw doc numbers are NEVER sent (only an optional masked value). The
// eKYC (Aadhaar/PAN provider) flow lives on the SDK too; review/verification is server/admin-only.
import type { KycDocument, KycDocType, EkycStartResult, EkycVerifyResult, BusinessKycStatus, BusinessType } from '@krishalaya/sdk-js';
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

/** Begin Aadhaar eKYC (screen 72). The RAW Aadhaar number is sent ONLY here; the server validates it, hands it to
 * the licensed verification provider, and persists ONLY a masked value (last four) + session ref (§4/DPDP — we never
 * store/log the raw id). PC-56 KYC-1a: the server needs a granted `kyc_identity_verification` consent first and matches
 * against the name ON FILE (the app sends none). Idempotent (Law 3). Throws so the screen can show a precise message. */
export async function startAadhaarEkyc(idNumber: string): Promise<EkycStartResult> {
  return apiClient().kyc.startEkyc({ docType: 'aadhaar', idNumber }, newId());
}

/** The consent purpose an identity check runs under (0254). Granted on screen 72 BEFORE the number is sent. */
export const KYC_CONSENT_PURPOSE = 'kyc_identity_verification';

/** Submit the OTP for an eKYC session (screen 73). Idempotent. On success the credential is tokenised server-side. */
export async function verifyAadhaarEkyc(sessionId: string, otp: string): Promise<EkycVerifyResult> {
  return apiClient().kyc.verifyEkyc({ sessionId, otp }, newId());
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
