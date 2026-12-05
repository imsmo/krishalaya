// apps/web-admin/src/test/kyc1c-org-kyc.spec.ts · PC-56 KYC-1c (founder D-10) · the organisation KYC desk's pure model.
// The console offers only what admin-api would allow (maker ≠ checker, evidence opened first), and prints a refusal BY NAME.
import { offeredActs, openedBy, refusalKey, refusalOf, docTypeKey, statusTone, type OrgKycDoc } from '../features/org-kyc/org-kyc';
import { en } from '../i18n/en';

const A = 'op-a'; const B = 'op-b';
const doc = (o: Partial<OrgKycDoc> = {}): OrgKycDoc => ({ id: 'd1', tenantId: 't1', tenantName: 'Synthetic FPO', docTypeCode: 'pan_org', status: 'pending',
  hasScan: true, docNoMasked: null, validUntil: null, createdAt: '2026-12-01', requestedBy: null, requestedAt: null, requestedAct: null,
  requestReasonCode: null, requestNote: null, decidedBy: null, ...o });

describe('KYC-1c · org KYC desk model', () => {
  it('request is offered only after I opened the scan, and only when nobody has requested yet', () => {
    expect(offeredActs(doc(), A, false).request).toBe(false);
    expect(offeredActs(doc(), A, true).request).toBe(true);
    expect(offeredActs(doc({ requestedBy: B, requestedAct: 'verify' }), A, true).request).toBe(false);
  });
  it('approve is NEVER offered to the requester; offered to a second operator who opened it', () => {
    const r = doc({ requestedBy: A, requestedAct: 'verify' });
    expect(offeredActs(r, A, true)).toMatchObject({ approve: false, cancel: true, waitingForSomeoneElse: true });
    expect(offeredActs(r, B, false).approve).toBe(false);
    expect(offeredActs(r, B, true)).toMatchObject({ approve: true, cancel: false });
  });
  it('nothing is offered on a decided document but opening it', () => {
    expect(offeredActs(doc({ status: 'verified' }), A, true)).toEqual({ reveal: true, request: false, approve: false, cancel: false, waitingForSomeoneElse: false });
    expect(offeredActs(doc({ hasScan: false }), A, true).reveal).toBe(false);
  });
  it('opened = a platform reveal by me', () => {
    const ds = [{ act: 'reveal', toStatus: 'pending', reasonCode: null, decidedByAdmin: A, via: 'platform', decidedAt: 'x' }];
    expect(openedBy(ds, A)).toBe(true); expect(openedBy(ds, B)).toBe(false); expect(openedBy(ds, null)).toBe(false);
  });
  it('refusals come back by name, and every one has a sentence', () => {
    expect(refusalOf(409, { code: 'SECOND_PERSON_REQUIRED' })).toBe('SECOND_PERSON_REQUIRED');
    expect(refusalOf(409, { code: 'ORG_KYC_ACT_REFUSED', refusal: 'EVIDENCE_NOT_OPENED' })).toBe('EVIDENCE_NOT_OPENED');
    expect(refusalOf(422, { code: 'ORG_KYC_REASON_REFUSED' })).toBe('REASON');
    expect(refusalOf(403, undefined)).toBe('ELEVATION');
    expect(refusalOf(500, undefined)).toBe('GENERIC');
    for (const c of ['NOT_AN_ORGANISATION_DOCUMENT', 'NO_SCAN', 'NOT_PENDING', 'ALREADY_REQUESTED', 'EVIDENCE_NOT_OPENED', 'NOT_REQUESTED',
      'NOT_YOUR_REQUEST', 'SECOND_PERSON_REQUIRED', 'REASON', 'ELEVATION', 'NOT_FOUND', 'STORAGE', 'GENERIC', 'nonsense']) {
      expect((en as Record<string, string>)[refusalKey(c)]).toBeTruthy();
    }
  });
  it('document types and statuses have labels', () => {
    for (const c of ['society_registration', 'pan_org', 'gst_cert', 'fssai_licence', 'bank_proof']) expect((en as Record<string, string>)[docTypeKey(c)!]).toBeTruthy();
    expect(docTypeKey('mystery')).toBeNull();
    expect(statusTone('verified')).toBe('success'); expect(statusTone('rejected')).toBe('danger');
  });
});
