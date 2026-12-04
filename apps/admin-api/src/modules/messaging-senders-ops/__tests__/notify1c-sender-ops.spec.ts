// apps/admin-api/src/modules/messaging-senders-ops/__tests__/notify1c-sender-ops.spec.ts · PC-56 NOTIFY-1c (founder D-12) · unit tests
// for the operator's half of a tenant's own sender: the state rules (an email domain is never operator-verified; a disabled sender is
// final), the two-person rule on an SMS header (maker ≠ checker → 409), the kill-switch, audit-in-tx, and the route guards.
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { refusalFor, nextStatus, SenderOpsNotFoundError, SenderOpsRefusedError } from '../domain/sender-ops.state';
import { SenderOpsService } from '../services/sender-ops.service';
import { MessagingSendersOpsController } from '../messaging-senders-ops.controller';
import { SenderActSchema, QuerySendersSchema } from '../dto/sender-ops.dto';
import { SecondPersonRequiredError } from '../../../core/approval/two-person-rule';
import { StepUpReauthGuard } from '../../../core/auth/step-up-reauth.guard';

const op1 = { userId: '00000000-0000-4000-8000-0000000000a1', roles: ['platform_providers_ops'], ip: '10.0.0.1', requestId: 'r1' } as any;
const op2 = { ...op1, userId: '00000000-0000-4000-8000-0000000000a2' };
const SID = '00000000-0000-4000-8000-0000000000s1'.replace('s', 'b');
const row = (over: Partial<any> = {}) => ({ id: SID, tenantId: 't1', channel: 'sms', status: 'pending', verifyRequestedBy: null, ...over });

describe('sender ops state rules', () => {
  it('an SMS header: request-verify on pending, then approve needs the request; disabled is final', () => {
    expect(refusalFor('request_verify', row() as any)).toBeNull();
    expect(refusalFor('approve', row() as any)).toBe('NOT_REQUESTED');
    expect(refusalFor('approve', row({ verifyRequestedBy: op1.userId }) as any)).toBeNull();
    expect(refusalFor('request_verify', row({ verifyRequestedBy: op1.userId }) as any)).toBe('ALREADY_REQUESTED');
    expect(refusalFor('approve', row({ status: 'verified', verifyRequestedBy: op1.userId }) as any)).toBe('NOT_PENDING');
    for (const act of ['request_verify', 'approve', 'disable'] as const) expect(refusalFor(act, row({ status: 'disabled' }) as any)).toBe('DISABLED');
  });
  it('an email domain is verified by the provider only — never by an operator; but it can be disabled', () => {
    expect(refusalFor('request_verify', row({ channel: 'email' }) as any)).toBe('EMAIL_VERIFIED_BY_PROVIDER');
    expect(refusalFor('approve', row({ channel: 'email', verifyRequestedBy: op1.userId }) as any)).toBe('EMAIL_VERIFIED_BY_PROVIDER');
    expect(refusalFor('disable', row({ channel: 'email', status: 'verified' }) as any)).toBeNull();
  });
  it('next status', () => {
    expect(nextStatus('approve', row() as any)).toBe('verified');
    expect(nextStatus('disable', row({ status: 'verified' }) as any)).toBe('disabled');
    expect(nextStatus('request_verify', row() as any)).toBe('pending');
  });
});

function harness(cur: any) {
  const client = { query: jest.fn() };
  const pool = { withTx: jest.fn(async (fn: any) => fn(client)) } as any;
  const audit = { write: jest.fn(async () => undefined) } as any;
  const repo = {
    list: jest.fn(async () => []),
    getForUpdate: jest.fn(async () => cur),
    requestVerify: jest.fn(async (_c: any, _id: string, by: string) => ({ ...cur, verifyRequestedBy: by })),
    approve: jest.fn(async (_c: any, _id: string, by: string) => ({ ...cur, status: 'verified', approvedBy: by })),
    disable: jest.fn(async (_c: any, _id: string, by: string, reason: string) => ({ ...cur, status: 'disabled', disabledBy: by, disabledReason: reason })),
  } as any;
  return { svc: new SenderOpsService(pool, audit, repo), repo, audit, client };
}

describe('SenderOpsService', () => {
  it('approve by the SAME operator who requested is a 409 SECOND_PERSON_REQUIRED and writes nothing', async () => {
    const h = harness(row({ verifyRequestedBy: op1.userId }));
    await expect(h.svc.approve(op1, SID, 'checked the DLT paperwork')).rejects.toBeInstanceOf(SecondPersonRequiredError);
    expect(h.repo.approve).not.toHaveBeenCalled();
    expect(h.audit.write).not.toHaveBeenCalled();
  });
  it('approve by a DIFFERENT operator verifies it, audited in the same tx', async () => {
    const h = harness(row({ verifyRequestedBy: op1.userId }));
    const out = await h.svc.approve(op2, SID, 'second check of the DLT paperwork');
    expect(out.status).toBe('verified');
    expect(h.repo.approve).toHaveBeenCalledWith(h.client, SID, op2.userId);
    expect(h.audit.write).toHaveBeenCalledWith(h.client, expect.objectContaining({ action: 'tenant_sender.approve', actorUserId: op2.userId, newValue: { status: 'verified' } }));
  });
  it('the kill-switch disables a verified email sender with a reason', async () => {
    const h = harness(row({ channel: 'email', status: 'verified' }));
    const out = await h.svc.disable(op1, SID, 'tenant domain reported for abuse');
    expect(out.status).toBe('disabled');
    expect(h.repo.disable).toHaveBeenCalledWith(h.client, SID, op1.userId, 'tenant domain reported for abuse');
    expect(h.audit.write).toHaveBeenCalledWith(h.client, expect.objectContaining({ action: 'tenant_sender.disable', reason: 'tenant domain reported for abuse' }));
  });
  it('refusals are typed: unknown → 404, a disabled sender → 409', async () => {
    await expect(harness(null).svc.disable(op1, SID, 'reason here')).rejects.toBeInstanceOf(SenderOpsNotFoundError);
    await expect(harness(row({ status: 'disabled' })).svc.disable(op1, SID, 'reason here')).rejects.toBeInstanceOf(SenderOpsRefusedError);
  });
});

describe('dto + guards', () => {
  it('a reason is required; unknown keys refused', () => {
    expect(SenderActSchema.safeParse({ reason: 'ok reason' }).success).toBe(true);
    expect(SenderActSchema.safeParse({}).success).toBe(false);
    expect(SenderActSchema.safeParse({ reason: 'ok reason', status: 'verified' }).success).toBe(false);
    expect(QuerySendersSchema.safeParse({ status: 'nope' }).success).toBe(false);
  });
  it('every write route carries step-up re-auth', () => {
    for (const m of ['requestVerify', 'approve', 'disable'] as const) {
      const guards = Reflect.getMetadata(GUARDS_METADATA, (MessagingSendersOpsController.prototype as any)[m]) ?? [];
      expect(guards).toContain(StepUpReauthGuard);
    }
  });
});
