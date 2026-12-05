// modules/identity/__tests__/follow2a-support-desk.spec.ts · PC-56 FOLLOW-2a · THE DESK BELONGS TO THE PLATFORM (F8-Q1 = A, F8-Q2 = yes,
// lead-applied 2026-12-05). Each of the FOUR tenant doors — team invite, team add-directly, role assign (+ approve), per-person override —
// refuses `support_agent` / a GRANT of its three keys by name (SUPPORT_DESK_IS_PLATFORM) BEFORE the idempotency record and the unit of
// work. The database wall (0262) is proved live in src/__tests__/follow2a-support-desk.integration.spec.ts.
import 'reflect-metadata';
import { UserTenantRoleService } from '../services/user-tenant-role.service';
import { TeamService } from '../services/team.service';
import { RolesController } from '../controllers/v1/roles.controller';
import { SWC_CODES, SwcRefusedError, namedSwcRefusal } from '../domain/swc.errors';
import {
  PLATFORM_DESK_KEYS, PLATFORM_DESK_ROLE_CODE, SUPPORT_DESK_REFUSAL, isPlatformDeskKey, isPlatformDeskRole, refusePlatformDeskKeyGrant,
  tenantSeatableStaffRoles,
} from '../domain/support-desk';
import type { RequestContext } from '../../../core/tenancy-context/request-context';

const codeOf = (p: Promise<unknown>) => p.then(() => 'ok', (e) => (e as { code?: string }).code ?? String(e));
/* eslint-disable @typescript-eslint/no-explicit-any */

function buildUtr(roleCodeOfRow: string | null = 'support_agent') {
  const order: string[] = [];
  const uow: any = { run: jest.fn(async () => { order.push('uow.run'); return 'x'; }) };
  const roles: any = { findByCode: jest.fn(async () => { order.push('roles.findByCode'); return null; }) };
  const noop: any = { write: jest.fn(), invalidate: jest.fn() };
  const utr: any = { roleCodeOf: jest.fn(async () => { order.push('utr.roleCodeOf'); return roleCodeOfRow; }), getForUpdate: jest.fn() };
  const planUsage = { assertMemberSeatAvailable: jest.fn() } as any;
  const svc = new UserTenantRoleService(uow, noop, noop, noop, utr, roles, {} as never, planUsage);
  const idem: any = { remember: jest.fn(async (_k: string, _u: string, _s: string, fn: () => Promise<unknown>) => { order.push('idem.remember'); return fn(); }) };
  const ctrl = new RolesController({} as never, {} as never, svc, idem);
  return { svc, ctrl, idem, uow, roles, utr, order };
}

function buildTeam() {
  const order: string[] = [];
  const uow: any = { run: jest.fn(async () => { order.push('uow.run'); return 'x'; }) };
  const idem: any = { remember: jest.fn(async () => { order.push('idem.remember'); return {}; }) };
  const repo: any = {
    roleByCodeTx: jest.fn(async () => { order.push('repo.roleByCodeTx'); return { id: 'r', code: 'support_agent', isStaff: true, isPlatform: false }; }),
    seatPlan: jest.fn(async () => null), seatsUsed: jest.fn(async () => 0), staffList: jest.fn(async () => []), invites: jest.fn(async () => []),
    proposals: jest.fn(async () => []), staffRoleCodes: jest.fn(async () => ['auditor', 'support_agent', 'tenant_admin', 'tenant_staff']),
    effectivePermissions: jest.fn(async () => new Map()),
  };
  const flags: any = { isEnabled: jest.fn(async () => false) };
  const config: any = { webhookSigningKek: '', isProd: false, auth: { accessTtlSec: 900 }, tenantConsoleBaseUrl: null };
  const noop: any = { write: jest.fn(), invalidate: jest.fn() };
  const svc = new TeamService(uow, noop, noop, idem, {} as never, config, noop, flags, repo, {} as never, {} as never, {} as never);
  return { svc, uow, idem, repo, order };
}

const admin = { userId: 'admin-1', permissions: new Set(['user.approve']), ip: null, requestId: null };
const ctx = { tenantId: 't1', userId: 'admin-1', permissions: new Set(['user.approve']) } as unknown as RequestContext;
const req = { ip: '127.0.0.1', headers: {} } as never;
const REASON = 'Seating a desk agent for the dispute backlog this week';

describe('PC-56 FOLLOW-2a · the support desk is the platform\'s (domain)', () => {
  it('the refusal is a named SWC code (409, a sentence) and 0262\'s trigger text maps onto it', () => {
    expect(SWC_CODES[SUPPORT_DESK_REFUSAL]).toEqual({ status: 409, message: 'The support desk (disputes, refunds and review moderation) belongs to the platform — it cannot be given inside an organisation. Nothing was changed.' });
    const e = namedSwcRefusal(Object.assign(new Error('[SUPPORT_DESK_IS_PLATFORM] order.refund is a platform support-desk key — PC-56 FOLLOW-2a (0262)'), { code: '23514' }));
    expect(e).toBeInstanceOf(SwcRefusedError);
    expect(e).toMatchObject({ code: SUPPORT_DESK_REFUSAL, httpStatus: 409 });
  });
  it('exactly one role and exactly the three trust keys (F8-Q2: review.moderate goes with the role)', () => {
    expect(PLATFORM_DESK_ROLE_CODE).toBe('support_agent');
    expect([...PLATFORM_DESK_KEYS].sort()).toEqual(['dispute.resolve', 'order.refund', 'review.moderate']);
    expect([isPlatformDeskRole('support_agent'), isPlatformDeskRole('tenant_staff'), isPlatformDeskRole(null)]).toEqual([true, false, false]);
    expect([isPlatformDeskKey('order.refund'), isPlatformDeskKey('order.manage'), isPlatformDeskKey(undefined)]).toEqual([true, false, false]);
  });
  it('a DENY of a desk key passes (taking away is the refusing direction); a grant is refused', () => {
    expect(() => refusePlatformDeskKeyGrant('dispute.resolve', false)).not.toThrow();
    expect(() => refusePlatformDeskKeyGrant('dispute.resolve', true)).toThrow(SwcRefusedError);
    expect(() => refusePlatformDeskKeyGrant('message.moderate', true)).not.toThrow();
  });
  it('the staff roles a tenant is offered never include the desk', () => {
    expect(tenantSeatableStaffRoles(['auditor', 'support_agent', 'tenant_staff'])).toEqual(['auditor', 'tenant_staff']);
  });
});

describe('PC-56 FOLLOW-2a · door 1 + 2 — team invite and add-directly', () => {
  it('invite {support_agent}: SUPPORT_DESK_IS_PLATFORM before the idempotency record, the role read or the unit of work', async () => {
    const { svc, idem, uow, order } = buildTeam();
    expect(await codeOf(svc.invite('t1', admin, { phone: '+919812300001', roleCode: 'support_agent' }, 'k1'))).toBe(SUPPORT_DESK_REFUSAL);
    expect(idem.remember).not.toHaveBeenCalled(); expect(uow.run).not.toHaveBeenCalled(); expect(order).toEqual([]);
  });
  it('add-directly {support_agent} (the live door while staff_invites is OFF): refused the same way', async () => {
    const { svc, idem, uow, order } = buildTeam();
    expect(await codeOf(svc.addDirectly('t1', admin, { phone: '+919812300001', roleCode: 'support_agent', reason: REASON }, 'k2'))).toBe(SUPPORT_DESK_REFUSAL);
    expect(idem.remember).not.toHaveBeenCalled(); expect(uow.run).not.toHaveBeenCalled(); expect(order).toEqual([]);
  });
  it('another staff role still reaches the idempotency record (the refusal is narrow)', async () => {
    const { svc, order } = buildTeam();
    await svc.addDirectly('t1', admin, { phone: '+919812300001', roleCode: 'tenant_staff', reason: REASON }, 'k3').catch(() => undefined);
    expect(order[0]).toBe('idem.remember');
  });
  it('the team overview never offers the desk as a staff role', async () => {
    const { svc } = buildTeam();
    const ov: any = await svc.overview('t1', admin, { limit: 25 });
    expect(ov.staffRoles).toEqual(['auditor', 'tenant_admin', 'tenant_staff']);
  });
});

describe('PC-56 FOLLOW-2a · door 3 — role assign (and approve)', () => {
  it('POST /v1/rbac/assignments {support_agent}: refused BEFORE idem.remember — no record, no role read, no unit of work', async () => {
    const { ctrl, idem, uow, roles, order } = buildUtr();
    expect(await codeOf(ctrl.assign(ctx, req, 'key-1', { userId: 'u-1', roleCode: 'support_agent' } as never))).toBe(SUPPORT_DESK_REFUSAL);
    expect(idem.remember).not.toHaveBeenCalled(); expect(roles.findByCode).not.toHaveBeenCalled(); expect(uow.run).not.toHaveBeenCalled();
    expect(order).toEqual([]);
  });
  it('the service alone: assign {support_agent} refused before any read', async () => {
    const { svc, uow, roles } = buildUtr();
    expect(await codeOf(svc.assign('t1', 'admin-1', { userId: 'u-1', roleCode: 'support_agent' } as never, null))).toBe(SUPPORT_DESK_REFUSAL);
    expect(roles.findByCode).not.toHaveBeenCalled(); expect(uow.run).not.toHaveBeenCalled();
  });
  it('approve on a support_agent row: refused after reading its role, BEFORE the unit of work', async () => {
    const { svc, uow, order } = buildUtr('support_agent');
    expect(await codeOf(svc.approve('t1', 'admin-1', 'utr-1', null))).toBe(SUPPORT_DESK_REFUSAL);
    expect(order).toEqual(['utr.roleCodeOf']); expect(uow.run).not.toHaveBeenCalled();
  });
});

describe('PC-56 FOLLOW-2a · door 4 — per-person overrides', () => {
  for (const key of ['dispute.resolve', 'order.refund', 'review.moderate']) {
    it(`a GRANT of ${key} is refused before any read or the unit of work — even when the actor holds it`, async () => {
      const { svc, uow } = buildUtr();
      expect(await codeOf(svc.setStaffOverride('t1', 'admin-1', new Set(['*']), { userTenantRoleId: 'utr-1', permissionCode: key, isGranted: true, reason: REASON } as never, null)))
        .toBe(SUPPORT_DESK_REFUSAL);
      expect(uow.run).not.toHaveBeenCalled();
    });
  }
  it('a DENY of a desk key still reaches the unit of work', async () => {
    const { svc, uow } = buildUtr();
    await svc.setStaffOverride('t1', 'admin-1', new Set(['*']), { userTenantRoleId: 'utr-1', permissionCode: 'order.refund', isGranted: false, reason: REASON } as never, null).catch(() => undefined);
    expect(uow.run).toHaveBeenCalledTimes(1);
  });
});
