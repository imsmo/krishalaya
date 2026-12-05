// apps/web-admin/src/features/org-kyc/org-kyc.ts · PURE model for the platform's organisation KYC desk (PC-56 KYC-1c, founder D-10).
// No React, no fetch → unit-tested. admin-api is the gate for every act (tenant.manage + step-up; maker ≠ checker; evidence opened
// first); this model only decides what to OFFER, so an operator is never shown a button the server will certainly refuse — and a refusal
// that does come back is printed by NAME, never as a generic failure.

export type OrgKycStatus = 'pending' | 'verified' | 'rejected' | 'expired';
export interface OrgKycDoc {
  id: string; tenantId: string; tenantName: string | null; docTypeCode: string; status: OrgKycStatus; hasScan: boolean;
  docNoMasked: string | null; validUntil: string | null; createdAt: string;
  requestedBy: string | null; requestedAt: string | null; requestedAct: 'verify' | 'reject' | null; requestReasonCode: string | null;
  requestNote: string | null; decidedBy: string | null;
}
export interface OrgKycDecision { act: string; toStatus: string; reasonCode: string | null; decidedByAdmin: string | null; via: string; decidedAt: string }

/** The organisation document types this desk knows a label for; anything else prints its code. */
const DOC_TYPES = ['society_registration', 'pan_org', 'gst_cert', 'fssai_licence', 'bank_proof'] as const;
export function docTypeKey(code: string): string | null {
  return (DOC_TYPES as readonly string[]).includes(code) ? `orgkyc.docType.${code}` : null;
}

export function statusTone(s: string): 'neutral' | 'success' | 'danger' | 'warning' {
  return s === 'verified' ? 'success' : s === 'rejected' ? 'danger' : s === 'expired' ? 'warning' : 'neutral';
}

/** What to offer `me` on this document. `opened` = I have revealed the scan (a reveal decision row with my id). */
export function offeredActs(d: OrgKycDoc, me: string | null, opened: boolean): { reveal: boolean; request: boolean; approve: boolean; cancel: boolean; waitingForSomeoneElse: boolean } {
  const pending = d.status === 'pending';
  const mine = !!me && d.requestedBy === me;
  return {
    reveal: d.hasScan,
    request: pending && d.hasScan && !d.requestedBy && opened,
    // `me` unknown ⇒ offer and let the server decide (lib/admin-auth adminUserId: the safe direction)
    approve: pending && !!d.requestedBy && !mine && opened,
    cancel: pending && mine,
    waitingForSomeoneElse: pending && mine,
  };
}

/** Did `me` open this document's scan? */
export function openedBy(decisions: readonly OrgKycDecision[], me: string | null): boolean {
  return !!me && decisions.some((x) => x.act === 'reveal' && x.via === 'platform' && x.decidedByAdmin === me);
}

/** The refusal codes admin-api names (domain/org-kyc-ops.state.ts) → the console's sentence. */
const REFUSALS = ['NOT_AN_ORGANISATION_DOCUMENT', 'NO_SCAN', 'NOT_PENDING', 'ALREADY_REQUESTED', 'EVIDENCE_NOT_OPENED', 'NOT_REQUESTED',
  'NOT_YOUR_REQUEST', 'SECOND_PERSON_REQUIRED', 'REASON', 'ELEVATION', 'NOT_FOUND', 'STORAGE'] as const;
export type OrgKycRefusal = (typeof REFUSALS)[number] | 'GENERIC';
export function refusalKey(code: string | undefined | null): string {
  const c = String(code ?? '').toUpperCase();
  return (REFUSALS as readonly string[]).includes(c) ? `orgkyc.refusal.${c}` : 'orgkyc.refusal.GENERIC';
}

/** An admin-api error body → the refusal code to print. */
export function refusalOf(status: number, body: { code?: string; refusal?: string } | undefined): OrgKycRefusal {
  if (body?.code === 'SECOND_PERSON_REQUIRED') return 'SECOND_PERSON_REQUIRED';
  if (body?.code === 'ORG_KYC_ACT_REFUSED' && body.refusal && (REFUSALS as readonly string[]).includes(body.refusal)) return body.refusal as OrgKycRefusal;
  if (body?.code === 'ORG_KYC_REASON_REFUSED') return 'REASON';
  if (body?.code === 'MEDIA_NOT_CONFIGURED') return 'STORAGE';
  if (status === 403) return 'ELEVATION';
  if (status === 404) return 'NOT_FOUND';
  return 'GENERIC';
}
