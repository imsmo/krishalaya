// apps/web-tenant/src/test/follow2a-support-desk.spec.ts · PC-56 FOLLOW-2a (F8-Q1 = A, F8-Q2 = yes) · the role pickers stop offering the
// platform's support desk, the override picker stops offering its three keys as a GRANT (a deny stays), and the API's refusal is a sentence
// in en / hi / gu (and ar) — never a raw code. The API (SUPPORT_DESK_IS_PLATFORM) and 0262 are the wall; this is the UX mirror.
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { RoleDef } from '@krishalaya/sdk-js';
import { PLATFORM_DESK_KEYS, PLATFORM_DESK_ROLE_CODE, assignableRoles, buildOverride, canGrantPermission, isRoleAssignable } from '../features/team/permissions';
import { SUPPORT_DESK_REFUSAL, SWC_CODES, swcCodeKey, tenantStaffRoleChoices } from '../features/swc/console';
import { en } from '../i18n/en';
import { hi } from '../i18n/hi';
import { gu } from '../i18n/gu';
import { ar } from '../i18n/ar';

const role = (over: Partial<RoleDef>): RoleDef => ({
  id: 'r', code: 'manager', defaultName: 'Manager', scope: 'tenant', requiresKyc: false, requiresApproval: false, moduleCode: null, isActive: true, ...over,
});
const UTR = '0190a0c1-2b3c-7d4e-8f90-1234567890ab';

describe('FOLLOW-2a · the role pickers never offer the support desk', () => {
  it('the assign picker drops support_agent (tenant-scoped and active, still not assignable)', () => {
    expect(PLATFORM_DESK_ROLE_CODE).toBe('support_agent');
    expect(isRoleAssignable(role({ code: 'support_agent' }))).toBe(false);
    expect(assignableRoles([role({ code: 'tenant_staff' }), role({ code: 'support_agent' })]).map((r) => r.code)).toEqual(['tenant_staff']);
  });
  it('the invite / add-directly pickers drop support_agent even if an older API still lists it', () => {
    expect(tenantStaffRoleChoices(['auditor', 'support_agent', 'tenant_staff'])).toEqual(['auditor', 'tenant_staff']);
  });
  it('the API mirror: the same role code and the same three keys as apps/api modules/identity/domain/support-desk.ts', () => {
    const api = fs.readFileSync(path.join(__dirname, '../../../api/src/modules/identity/domain/support-desk.ts'), 'utf8');
    expect(api).toContain(`PLATFORM_DESK_ROLE_CODE = '${PLATFORM_DESK_ROLE_CODE}'`);
    expect(api).toContain(`new Set([${[...PLATFORM_DESK_KEYS].map((k) => `'${k}'`).join(', ')}])`);
  });
});

describe('FOLLOW-2a · the override picker never offers a desk key as a GRANT', () => {
  for (const key of ['dispute.resolve', 'order.refund', 'review.moderate']) {
    it(`${key}: not grantable, even to '*'; a grant is refused 'platformDesk'; a deny passes`, () => {
      expect(canGrantPermission(key, new Set(['*']))).toBe(false);
      expect(canGrantPermission(key)).toBe(false);
      expect(buildOverride({ userTenantRoleId: UTR, permissionCode: key, isGranted: 'true' })).toEqual({ ok: false, error: 'platformDesk' });
      expect(buildOverride({ userTenantRoleId: UTR, permissionCode: key, isGranted: 'false' })).toEqual({ ok: true, value: { userTenantRoleId: UTR, permissionCode: key, isGranted: false } });
    });
  }
  it('another key is still grantable (the refusal is narrow)', () => {
    expect(canGrantPermission('message.moderate')).toBe(true);
  });
});

describe('FOLLOW-2a · the refusal is a sentence in every console language', () => {
  it('SUPPORT_DESK_IS_PLATFORM is a known SWC code with its own key in en / hi / gu / ar', () => {
    expect(SUPPORT_DESK_REFUSAL).toBe('SUPPORT_DESK_IS_PLATFORM');
    expect(SWC_CODES as readonly string[]).toContain(SUPPORT_DESK_REFUSAL);
    const k = swcCodeKey(SUPPORT_DESK_REFUSAL);
    expect(k).toBe('swc.code.SUPPORT_DESK_IS_PLATFORM');
    for (const cat of [en, hi, gu, ar] as Array<Record<string, string>>) expect((cat[k] ?? '').length).toBeGreaterThan(20);
    expect((hi as Record<string, string>)[k]).not.toBe((en as Record<string, string>)[k]);
    expect((gu as Record<string, string>)[k]).not.toBe((en as Record<string, string>)[k]);
  });
});
