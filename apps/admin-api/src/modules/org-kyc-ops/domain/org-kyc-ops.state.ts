// apps/admin-api/src/modules/org-kyc-ops/domain/org-kyc-ops.state.ts · PC-56 KYC-1c (founder D-10) · THE PLATFORM'S ORGANISATION DESK.
// Law 5: the operator's moves on an organisation's KYC document live here and nowhere else in this module.
//
// An organisation (a cooperative, an FPO, a company) proves itself with documents — registration certificate, organisation PAN, GSTIN
// certificate (kyc_org_requirements). Its OWN staff can never certify them (0254 trg_kyc_documents_org_outsider; the tenant desk keeps
// refusing ORG_STAFF_SELF_CERTIFICATION). Until now NOBODY could, so no organisation could ever read "verified" and go-live payouts stayed
// blocked on `kyc`. This desk is that nobody, done by TWO platform operators:
//   • reveal  — open the scan (a 120-second signed link). Every reveal is a decision row (act `reveal`, a reason ≥ 20 chars) AND an
//               audit row; an operator who has not opened the evidence cannot request or approve (EVIDENCE_NOT_OPENED);
//   • request — operator A proposes `verify`, or `reject` with a coded ground (kyc_decision_reason, acts ∋ reject);
//   • approve — a DIFFERENT operator B (assertSecondPerson here; ck_kyc_platform_two_people + trg_kyc_documents_platform_review in 0256 for
//               every future caller) moves the document to exactly what A requested. A cannot approve their own request;
//   • cancel  — A withdraws their own request while it is still pending.
// Nothing here touches a person's KYC: subject_kind must be 'organisation' (ck_kyc_platform_only_org).
import { HttpException, HttpStatus } from '@nestjs/common';

export type OrgKycAct = 'reveal' | 'request' | 'approve' | 'cancel';
export type RequestedAct = 'verify' | 'reject';
export type KycStatus = 'pending' | 'verified' | 'rejected' | 'expired';

export interface OrgDocFacts {
  subjectKind: 'user' | 'organisation';
  status: KycStatus;
  hasScan: boolean;
  requestedBy: string | null;
  requestedAct: RequestedAct | null;
}

/** null = allowed; otherwise the refusal code the console prints. `opened` = this operator has revealed this document's scan. */
export function refusalFor(act: OrgKycAct, d: OrgDocFacts, actor: string, opened: boolean): string | null {
  if (d.subjectKind !== 'organisation') return 'NOT_AN_ORGANISATION_DOCUMENT';
  switch (act) {
    case 'reveal':
      return d.hasScan ? null : 'NO_SCAN';
    case 'request':
      if (d.status !== 'pending') return 'NOT_PENDING';
      if (d.requestedBy) return 'ALREADY_REQUESTED';
      if (!d.hasScan) return 'NO_SCAN';
      if (!opened) return 'EVIDENCE_NOT_OPENED';
      return null;
    case 'approve':
      if (d.status !== 'pending') return 'NOT_PENDING';
      if (!d.requestedBy) return 'NOT_REQUESTED';
      // the SAME operator is refused by assertSecondPerson (409 SECOND_PERSON_REQUIRED) — named by the rule, not by this desk
      if (d.requestedBy !== actor && !opened) return 'EVIDENCE_NOT_OPENED';
      return null;
    case 'cancel':
      if (d.status !== 'pending') return 'NOT_PENDING';
      if (!d.requestedBy) return 'NOT_REQUESTED';
      if (d.requestedBy !== actor) return 'NOT_YOUR_REQUEST';
      return null;
  }
}

/** The status an approval leads to — exactly what was requested. */
export function approvedStatus(requested: RequestedAct): 'verified' | 'rejected' {
  return requested === 'verify' ? 'verified' : 'rejected';
}

export class OrgKycDocNotFoundError extends HttpException {
  constructor(id: string) { super({ code: 'ORG_KYC_DOCUMENT_NOT_FOUND', message: `No organisation KYC document ${id}.` }, HttpStatus.NOT_FOUND); }
}
export class OrgKycRefusedError extends HttpException {
  constructor(act: OrgKycAct, code: string) {
    super({ code: 'ORG_KYC_ACT_REFUSED', message: `The document cannot be moved by ${act} (${code}).`, act, refusal: code }, HttpStatus.CONFLICT);
  }
}
export class OrgKycReasonRefusedError extends HttpException {
  constructor(code: string, why: 'unknown' | 'not_a_reject_ground' | 'needs_note') {
    super({ code: 'ORG_KYC_REASON_REFUSED', message: `The ground ${code} cannot be used here (${why}).`, reason: code, refusal: why }, HttpStatus.UNPROCESSABLE_ENTITY);
  }
}
