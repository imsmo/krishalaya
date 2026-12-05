// apps/admin-api/src/modules/org-kyc-ops/__tests__/kyc1c-org-kyc-ops.spec.ts · PC-56 KYC-1c (founder D-10) · unit.
// The platform's organisation desk: the state rules (organisation documents only; evidence opened before a request or an approval; one
// request at a time; only the requester cancels), maker ≠ checker on approve (409 SECOND_PERSON_REQUIRED, before anything is written),
// every reveal recorded (decision row + audit row) or nothing at all, and the route guards.
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { refusalFor, approvedStatus, OrgKycRefusedError, OrgKycReasonRefusedError } from '../domain/org-kyc-ops.state';
import { OrgKycOpsService } from '../services/org-kyc-ops.service';
import { OrgKycOpsController } from '../org-kyc-ops.controller';
import { RequestDecisionSchema, RevealSchema } from '../dto/org-kyc-ops.dto';
import { SecondPersonRequiredError } from '../../../core/approval/two-person-rule';
import { StepUpReauthGuard } from '../../../core/auth/step-up-reauth.guard';

const A = { userId: '00000000-0000-4000-8000-0000000000a1', roles: ['platform_tenant_ops'], ip: '10.0.0.1', requestId: 'r1' } as any;
const B = { ...A, userId: '00000000-0000-4000-8000-0000000000a2' };
const DOC = '00000000-0000-4000-8000-0000000000d1';
const doc = (over: Partial<any> = {}) => ({ id: DOC, tenantId: 't1', subjectKind: 'organisation', docTypeCode: 'pan_org', status: 'pending', hasScan: true,
  requestedBy: null, requestedAct: null, requestReasonCode: null, requestNote: null, ...over });

describe('org KYC desk · state rules', () => {
  it('a person\'s document is never this desk\'s', () => {
    for (const act of ['reveal', 'request', 'approve', 'cancel'] as const) {
      expect(refusalFor(act, doc({ subjectKind: 'user' }) as any, A.userId, true)).toBe('NOT_AN_ORGANISATION_DOCUMENT');
    }
  });
  it('request needs a pending document with a scan the operator has OPENED, and no request already', () => {
    expect(refusalFor('request', doc() as any, A.userId, true)).toBeNull();
    expect(refusalFor('request', doc() as any, A.userId, false)).toBe('EVIDENCE_NOT_OPENED');
    expect(refusalFor('request', doc({ hasScan: false }) as any, A.userId, true)).toBe('NO_SCAN');
    expect(refusalFor('request', doc({ status: 'verified' }) as any, A.userId, true)).toBe('NOT_PENDING');
    expect(refusalFor('request', doc({ requestedBy: B.userId, requestedAct: 'verify' }) as any, A.userId, true)).toBe('ALREADY_REQUESTED');
  });
  it('approve needs a request and the approver\'s own look at the evidence', () => {
    expect(refusalFor('approve', doc() as any, B.userId, true)).toBe('NOT_REQUESTED');
    const req = doc({ requestedBy: A.userId, requestedAct: 'verify' });
    expect(refusalFor('approve', req as any, B.userId, false)).toBe('EVIDENCE_NOT_OPENED');
    expect(refusalFor('approve', req as any, B.userId, true)).toBeNull();
    expect(refusalFor('approve', { ...req, status: 'rejected' } as any, B.userId, true)).toBe('NOT_PENDING');
  });
  it('cancel: only the requester, only while pending', () => {
    const req = doc({ requestedBy: A.userId, requestedAct: 'verify' });
    expect(refusalFor('cancel', req as any, A.userId, false)).toBeNull();
    expect(refusalFor('cancel', req as any, B.userId, false)).toBe('NOT_YOUR_REQUEST');
    expect(refusalFor('cancel', doc() as any, A.userId, false)).toBe('NOT_REQUESTED');
  });
  it('approval moves to exactly what was requested', () => {
    expect(approvedStatus('verify')).toBe('verified');
    expect(approvedStatus('reject')).toBe('rejected');
  });
});

describe('org KYC desk · DTOs', () => {
  it('a reveal names a reason of at least 20 characters', () => {
    expect(RevealSchema.safeParse({ reason: 'checking' }).success).toBe(false);
    expect(RevealSchema.safeParse({ reason: 'matching the registration number' }).success).toBe(true);
  });
  it('a reject request carries a coded ground', () => {
    expect(RequestDecisionSchema.safeParse({ act: 'reject' }).success).toBe(false);
    expect(RequestDecisionSchema.safeParse({ act: 'reject', reasonCode: 'gstin_not_matching' }).success).toBe(true);
    expect(RequestDecisionSchema.safeParse({ act: 'verify' }).success).toBe(true);
    expect(RequestDecisionSchema.safeParse({ act: 'verify', extra: 1 }).success).toBe(false);
  });
});

function harness(cur: any, opts: { opened?: boolean; reason?: any; storeThrows?: boolean } = {}) {
  const client = { query: jest.fn() };
  const pool = { withTx: jest.fn(async (fn: any) => fn(client)) } as any;
  const writes: string[] = [];
  const repo = {
    getForUpdate: jest.fn(async () => cur),
    openedBy: jest.fn(async () => opts.opened ?? true),
    reasonMeta: jest.fn(async () => opts.reason ?? null),
    scanKey: jest.fn(async () => 'tenants/t1/kyc/pan.pdf'),
    insertDecision: jest.fn(async (_c: any, d: any) => { writes.push(`decision:${d.act}`); }),
    request: jest.fn(async () => { writes.push('request'); }),
    approve: jest.fn(async (_c: any, _id: string, _by: string, to: string) => { writes.push(`approve:${to}`); }),
    cancel: jest.fn(async () => { writes.push('cancel'); }),
  } as any;
  const audit = { write: jest.fn(async (_c: any, e: any) => { writes.push(`audit:${e.action}`); }) } as any;
  const store = { presignDownload: jest.fn(() => { if (opts.storeThrows) throw new Error('not configured'); return 'https://signed.example.invalid/x'; }), expirySec: 120,
    // PC-56 FOLLOW-2b: reveal now signs through the variant that also returns the URL's real lifetime
    presignDownloadWithExpiry: jest.fn(() => { if (opts.storeThrows) throw new Error('not configured'); return { url: 'https://signed.example.invalid/x', expiresSec: 120 }; }) } as any;
  return { svc: new OrgKycOpsService(pool, audit, repo, store), writes, repo, store };
}

describe('org KYC desk · service', () => {
  it('reveal: a signed link, a decision row AND an audit row', async () => {
    const h = harness(doc());
    const r = await h.svc.reveal(A, DOC, 'matching the registration number');
    expect(r).toEqual({ url: 'https://signed.example.invalid/x', expiresInSec: 120 });
    expect(h.writes).toEqual(['decision:reveal', 'audit:org_kyc.reveal']);
  });
  it('reveal fails closed when storage is not configured — nothing recorded', async () => {
    const h = harness(doc(), { storeThrows: true });
    await expect(h.svc.reveal(A, DOC, 'matching the registration number')).rejects.toThrow();
    expect(h.writes).toEqual([]);
  });
  it('A requests; A cannot approve their own request (409, before any write); B approves → verified', async () => {
    const h1 = harness(doc());
    await h1.svc.request(A, DOC, { act: 'verify' } as any);
    expect(h1.writes).toEqual(['request', 'audit:org_kyc.request']);

    const requested = doc({ requestedBy: A.userId, requestedAct: 'verify' });
    const h2 = harness(requested);
    await expect(h2.svc.approve(A, DOC, 'looks right')).rejects.toBeInstanceOf(SecondPersonRequiredError);
    expect(h2.writes).toEqual([]);

    const h3 = harness(requested);
    await h3.svc.approve(B, DOC, 'second look agrees');
    expect(h3.writes).toEqual(['approve:verified', 'decision:verify', 'audit:org_kyc.approve_verify']);
  });
  it('approving without having opened the evidence is refused by name', async () => {
    const h = harness(doc({ requestedBy: A.userId, requestedAct: 'verify' }), { opened: false });
    await expect(h.svc.approve(B, DOC, 'ok')).rejects.toBeInstanceOf(OrgKycRefusedError);
    expect(h.writes).toEqual([]);
  });
  it('a reject ground must be a known REJECT ground, with a note when it needs one', async () => {
    await expect(harness(doc()).svc.request(A, DOC, { act: 'reject', reasonCode: 'nope' } as any)).rejects.toBeInstanceOf(OrgKycReasonRefusedError);
    await expect(harness(doc(), { reason: { acts: ['request_more'], needsNote: false } }).svc.request(A, DOC, { act: 'reject', reasonCode: 'x' } as any))
      .rejects.toBeInstanceOf(OrgKycReasonRefusedError);
    await expect(harness(doc(), { reason: { acts: ['reject'], needsNote: true } }).svc.request(A, DOC, { act: 'reject', reasonCode: 'registration_unverifiable' } as any))
      .rejects.toBeInstanceOf(OrgKycReasonRefusedError);
    const ok = harness(doc(), { reason: { acts: ['reject'], needsNote: false } });
    await ok.svc.request(A, DOC, { act: 'reject', reasonCode: 'gstin_not_matching' } as any);
    expect(ok.repo.request).toHaveBeenCalledWith(expect.anything(), DOC, A.userId, 'reject', 'gstin_not_matching', null);
  });
});

describe('org KYC desk · routes', () => {
  it('every act requires step-up re-auth', () => {
    for (const m of ['reveal', 'request', 'approve', 'cancel'] as const) {
      const guards = Reflect.getMetadata(GUARDS_METADATA, (OrgKycOpsController.prototype as any)[m]) ?? [];
      expect(guards).toContain(StepUpReauthGuard);
    }
    for (const m of ['list', 'get'] as const) {
      expect(Reflect.getMetadata(GUARDS_METADATA, (OrgKycOpsController.prototype as any)[m]) ?? []).not.toContain(StepUpReauthGuard);
    }
  });
});
