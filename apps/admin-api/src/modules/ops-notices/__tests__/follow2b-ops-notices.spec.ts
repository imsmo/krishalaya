// apps/admin-api/src/modules/ops-notices/__tests__/follow2b-ops-notices.spec.ts · PC-56 FOLLOW-2b (item 2, founder N-Q1).
// Pinned without a database (the real-Postgres proof, in the kv_admin realm, is apps/api/src/__tests__/follow2b-ops-notices.integration.spec.ts):
//   • the reader LEFT JOINs tenants (a platform notice — tenant NULL — is never dropped) and maps it to scope 'platform', organisation null;
//   • acknowledge works for every kind: no `kind =` filter, one UPDATE guarded on still-open, one audit row with the reason, a 409 on the
//     second, a 404 on an unknown id, a 400 on a missing reason before anything is written;
//   • the gates: ops.notices.read / ops.notices.manage (+ step-up) — granted to super_admin and platform_support_oversight, and to nobody else;
//   • setup-calls' own reader is a LEFT JOIN too.
import 'reflect-metadata';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { OpsNoticesService } from '../ops-notices.service';
import { OpsNoticesController } from '../ops-notices.controller';
import { StepUpReauthGuard } from '../../../core/auth/step-up-reauth.guard';
import { REQUIRE_OWNER_PERMISSION, OwnerPermissions, ownerRoleCatalogue, resolveOwnerPermissions, hasOwnerPermission } from '../../../core/rbac/owner-roles';

const norm = (s: string) => s.replace(/\s+/g, ' ');
const actor = { userId: '11111111-1111-4111-8111-111111111111', roles: ['platform_support_oversight'], ip: '10.0.0.1', requestId: 'r-2b' } as any;

function fakePool(row: Record<string, unknown> | undefined) {
  const sqls: Array<{ sql: string; params: unknown[] }> = [];
  const c = { query: jest.fn(async (sql: string, params: unknown[] = []) => {
    sqls.push({ sql: norm(sql), params });
    if (/FOR UPDATE/.test(sql)) return { rows: row ? [row] : [] };
    if (/^\s*UPDATE platform_ops_notices/.test(sql)) return { rows: [{ acknowledged_at: '2026-12-05T10:00:00.000Z' }] };
    if (/FROM platform_ops_notices n/.test(sql)) return { rows: [
      { id: 'n1', kind: 'sms_budget_80', tenant_id: null, org: null, ref_id: 'r1', summary: { day: '2026-12-05' }, created_at: '2026-12-05T09:00:00Z', age_s: '3600' },
      { id: 'n2', kind: 'setup_call_requested', tenant_id: 't1', org: 'Org', ref_id: 'r2', summary: {}, created_at: '2026-12-05T08:00:00Z', age_s: '7200' },
    ] };
    return { rows: [] };
  }) };
  const audits: any[] = [];
  const pool = { query: c.query, withTx: async (fn: (x: unknown) => Promise<unknown>) => fn(c) } as any;
  const audit = { write: jest.fn(async (_c: unknown, a: unknown) => { audits.push(a); }) } as any;
  return { svc: new OpsNoticesService(pool, audit), sqls, audits };
}

describe('FOLLOW-2b · the ops-notices reader', () => {
  it('LEFT JOINs tenants, filters only on open, and maps a tenant-NULL notice to scope platform with organisation null', async () => {
    const { svc, sqls } = fakePool(undefined);
    const out = await svc.listOpen({});
    expect(sqls[0].sql).toContain('FROM platform_ops_notices n LEFT JOIN tenants t ON t.id = n.tenant_id');
    expect(sqls[0].sql).toContain('WHERE n.acknowledged_at IS NULL ORDER BY');
    expect(out[0]).toMatchObject({ id: 'n1', scope: 'platform', tenantId: null, organisation: null, kind: 'sms_budget_80', ageSeconds: 3600 });
    expect(out[1]).toMatchObject({ id: 'n2', scope: 'tenant', tenantId: 't1', organisation: 'Org' });
  });

  it('scope and kind filters are parameterised; the limit is clamped to 200', async () => {
    const { svc, sqls } = fakePool(undefined);
    await svc.listOpen({ scope: 'platform', kind: 'sms_budget_100', limit: 5000 });
    expect(sqls[0].sql).toContain('AND n.tenant_id IS NULL AND n.kind = $1');
    expect(sqls[0].params).toEqual(['sms_budget_100', 200]);
    await svc.listOpen({ scope: 'tenant' });
    expect(sqls[1].sql).toContain('AND n.tenant_id IS NOT NULL');
  });
});

describe('FOLLOW-2b · acknowledge, for every kind', () => {
  it.each(['sms_budget_80', 'sms_budget_100', 'notification_failed_final', 'order_dispute_unpausable', 'setup_call_requested'])('%s: one guarded UPDATE, one audit row with the reason', async (kind) => {
    const { svc, sqls, audits } = fakePool({ id: 'n1', kind, tenant_id: kind === 'setup_call_requested' ? 't1' : null, ref_id: 'r1', acknowledged_at: null });
    const out = await svc.acknowledge(actor, 'n1', { reason: '  Seen and handled  ' });
    expect(out).toEqual({ id: 'n1', kind, acknowledgedAt: '2026-12-05T10:00:00.000Z' });
    const upd = sqls.filter((s) => s.sql.startsWith('UPDATE'));
    expect(upd).toHaveLength(1);
    expect(upd[0].sql).toContain('SET acknowledged_by = $2, acknowledged_at = now() WHERE id = $1 AND acknowledged_at IS NULL');
    expect(upd[0].sql).not.toContain('kind =');
    expect(upd[0].params).toEqual(['n1', actor.userId]);
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ action: 'ops_notice.acknowledged', entityType: 'platform_ops_notice', entityId: 'n1', reason: 'Seen and handled', actorUserId: actor.userId,
      newValue: { acknowledged: true, kind, scope: kind === 'setup_call_requested' ? 'tenant' : 'platform' } });
  });

  it('a second acknowledge is a 409 by name; nothing written', async () => {
    const { svc, sqls, audits } = fakePool({ id: 'n1', kind: 'sms_budget_80', tenant_id: null, ref_id: 'r1', acknowledged_at: '2026-12-05T09:30:00Z' });
    await expect(svc.acknowledge(actor, 'n1', { reason: 'Seen and handled' })).rejects.toMatchObject({ status: 409, response: { code: 'OPS_NOTICE_ALREADY_ACKNOWLEDGED' } });
    expect(sqls.some((s) => s.sql.startsWith('UPDATE'))).toBe(false);
    expect(audits).toHaveLength(0);
  });

  it('an unknown id is a 404; a missing or short reason is a 400 before any query', async () => {
    const a = fakePool(undefined);
    await expect(a.svc.acknowledge(actor, 'nope', { reason: 'Seen and handled' })).rejects.toMatchObject({ status: 404 });
    const b = fakePool({ id: 'n1', kind: 'sms_budget_80', tenant_id: null, ref_id: 'r1', acknowledged_at: null });
    for (const reason of ['', '  ', 'ok', 'x'.repeat(301)]) await expect(b.svc.acknowledge(actor, 'n1', { reason })).rejects.toMatchObject({ status: 400 });
    expect(b.sqls).toHaveLength(0);
  });
});

describe('FOLLOW-2b · the gates (N-Q1)', () => {
  const proto = OpsNoticesController.prototype as any;
  it('read = ops.notices.read; acknowledge = ops.notices.manage behind step-up', () => {
    expect(OwnerPermissions.OpsNoticesRead).toBe('ops.notices.read');
    expect(OwnerPermissions.OpsNoticesManage).toBe('ops.notices.manage');
    expect(Reflect.getMetadata(REQUIRE_OWNER_PERMISSION, proto.list)).toBe('ops.notices.read');
    expect(Reflect.getMetadata(REQUIRE_OWNER_PERMISSION, proto.acknowledge)).toBe('ops.notices.manage');
    expect(Reflect.getMetadata(GUARDS_METADATA, proto.acknowledge)).toEqual([StepUpReauthGuard]);
  });

  it('granted to super_admin and platform_support_oversight, and to no other role', () => {
    const holders = (code: string) => ownerRoleCatalogue().filter((r) => !r.isGodMode && r.permissions.includes(code)).map((r) => r.role);
    expect(holders('ops.notices.read')).toEqual(['platform_support_oversight']);
    expect(holders('ops.notices.manage')).toEqual(['platform_support_oversight']);
    expect(hasOwnerPermission(resolveOwnerPermissions(['super_admin']), 'ops.notices.manage')).toBe(true);
    expect(hasOwnerPermission(resolveOwnerPermissions(['platform_tenant_ops']), 'ops.notices.read')).toBe(false);
    expect(hasOwnerPermission(resolveOwnerPermissions(['platform_support_oversight_viewer']), 'ops.notices.read')).toBe(false);
  });

  it('setup-calls\' own reader is a LEFT JOIN too (a platform notice is never dropped)', () => {
    const src = norm(readFileSync(join(__dirname, '../../setup-calls-ops/setup-calls-ops.service.ts'), 'utf8'));
    expect(src).toContain('FROM platform_ops_notices n LEFT JOIN tenants t ON t.id = n.tenant_id');
    expect(src).not.toMatch(/FROM platform_ops_notices n JOIN tenants/);
  });
});
