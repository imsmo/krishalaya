// apps/admin-api/src/modules/messaging-senders-ops/__tests__/notify1c-sender-ops.integration.spec.ts · PC-56 NOTIFY-1c (founder D-12)
// REAL Postgres (schema apps/api builds, 0253). Proves the admin realm's half of a tenant's own sender:
//   • an SMS header is verified only by TWO DIFFERENT operators (request → approve; the same person approving is refused before the DB,
//     and the DB's ck_tms_sms_verified_two_people / ck_tms_maker_ne_checker refuse it for any future caller);
//   • an email domain is never verified by an operator (EMAIL_VERIFIED_BY_PROVIDER);
//   • the kill-switch disables a sender with a reason, writes the audit row in the same transaction, and a disabled sender is final.
// Uses its own tenant and users (makeTenant / makeUser) — nothing seeded is touched. Runs only when DATABASE_ADMIN_URL is set.
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { AdminConfig } from '../../../core/config/admin-config';
import { AdminPool } from '../../../core/database/admin-pool';
import { AdminAuditWriter } from '../../../core/audit/admin-audit.writer';
import { SecondPersonRequiredError } from '../../../core/approval/two-person-rule';
import { SenderOpsRepository } from '../repositories/sender-ops.repository';
import { SenderOpsService } from '../services/sender-ops.service';
import { SenderOpsRefusedError } from '../domain/sender-ops.state';
import { makeTenant, makeUser } from '../../../../test/integration-fixtures';

const APP_URL = process.env.DATABASE_ADMIN_URL ?? process.env.DATABASE_URL;
const run = APP_URL ? describe : describe.skip;

const actorOf = (userId: string) => ({ userId, roles: ['platform_providers_ops'], amr: ['hwk'], authTimeSec: Math.floor(Date.now() / 1000), sessionId: '',
  permissions: new Set(['providers.manage']), ip: '10.0.0.1', requestId: 'itest' } as any);

run('messaging-senders-ops (integration, real Postgres — maker ≠ checker, kill-switch, audit)', () => {
  let pool: AdminPool; let inspect: Pool; let svc: SenderOpsService; let repo: SenderOpsRepository;
  let tenantId = ''; let ownerId = ''; let smsId = ''; let emailId = '';
  const maker = actorOf(randomUUID()); const checker = actorOf(randomUUID());

  beforeAll(async () => {
    const config = new AdminConfig({ NODE_ENV: 'test', DATABASE_ADMIN_URL: APP_URL, ADMIN_JWT_SECRET: 's'.repeat(40) });
    pool = new AdminPool(config);
    repo = new SenderOpsRepository(pool);
    svc = new SenderOpsService(pool, new AdminAuditWriter(pool), repo);
    inspect = new Pool({ connectionString: APP_URL });
    tenantId = await makeTenant(inspect);
    ownerId = await makeUser(inspect);
    smsId = (await inspect.query(`INSERT INTO tenant_messaging_senders (tenant_id, channel, sms_header, display_name, created_by)
      VALUES ($1,'sms','KVITST','ITest Sender',$2) RETURNING id`, [tenantId, ownerId])).rows[0].id;
    emailId = (await inspect.query(`INSERT INTO tenant_messaging_senders (tenant_id, channel, from_domain, from_local_part, display_name, created_by)
      VALUES ($1,'email','itest-sender.example.invalid','hello','ITest Sender',$2) RETURNING id`, [tenantId, ownerId])).rows[0].id;
  }, 30000);

  afterAll(async () => {
    await inspect?.end();
    await pool?.onModuleDestroy();
  });

  it('lists across tenants by filter', async () => {
    const rows = await svc.list({ tenantId, limit: 10 } as any);
    expect(rows.map((r) => r.id).sort()).toEqual([smsId, emailId].sort());
    expect(rows.every((r) => r.status === 'pending')).toBe(true);
  });

  it('SMS header: approve before a request is refused; the same operator cannot approve; a DIFFERENT one verifies it; audit ×2', async () => {
    await expect(svc.approve(maker, smsId, 'paperwork checked')).rejects.toBeInstanceOf(SenderOpsRefusedError);   // NOT_REQUESTED
    const req = await svc.requestVerify(maker, smsId, 'DLT paperwork checked');
    expect(req.status).toBe('pending');
    expect(req.verifyRequestedBy).toBe(maker.userId);
    await expect(svc.requestVerify(checker, smsId, 'again')).rejects.toBeInstanceOf(SenderOpsRefusedError);      // ALREADY_REQUESTED
    await expect(svc.approve(maker, smsId, 'self approve')).rejects.toBeInstanceOf(SecondPersonRequiredError);   // maker ≠ checker
    expect((await inspect.query(`SELECT status FROM tenant_messaging_senders WHERE id=$1`, [smsId])).rows[0].status).toBe('pending');

    const ok = await svc.approve(checker, smsId, 'second person approves');
    expect(ok.status).toBe('verified');
    expect(ok.approvedBy).toBe(checker.userId);
    expect(ok.verifiedAt).not.toBeNull();
    const au = await inspect.query(`SELECT action FROM audit_log WHERE entity_type='tenant_messaging_sender' AND entity_id=$1 ORDER BY created_at`, [smsId]);
    expect(au.rows.map((r: any) => r.action)).toEqual(['tenant_sender.request_verify', 'tenant_sender.approve']);
  });

  it('the database itself refuses one person in both roles (any future caller)', async () => {
    const other = await makeTenant(inspect);
    const id = (await inspect.query(`INSERT INTO tenant_messaging_senders (tenant_id, channel, sms_header, display_name, created_by)
      VALUES ($1,'sms','KVITSU','ITest Sender',$2) RETURNING id`, [other, ownerId])).rows[0].id;
    const same = randomUUID();
    await expect(inspect.query(`UPDATE tenant_messaging_senders SET verify_requested_by=$2, approved_by=$2, status='verified', verified_at=now() WHERE id=$1`, [id, same]))
      .rejects.toMatchObject({ code: '23514' });
  });

  it('an email domain is never verified by an operator', async () => {
    await expect(svc.requestVerify(maker, emailId, 'try')).rejects.toBeInstanceOf(SenderOpsRefusedError);
    await expect(svc.approve(checker, emailId, 'try')).rejects.toBeInstanceOf(SenderOpsRefusedError);
  });

  it('kill-switch: disable with a reason (audit in the same tx); a disabled sender is final', async () => {
    const off = await svc.disable(maker, smsId, 'tenant reported misuse');
    expect(off.status).toBe('disabled');
    expect(off.disabledBy).toBe(maker.userId);
    expect(off.disabledReason).toBe('tenant reported misuse');
    await expect(svc.disable(checker, smsId, 'again')).rejects.toBeInstanceOf(SenderOpsRefusedError);   // DISABLED
    await expect(inspect.query(`UPDATE tenant_messaging_senders SET status='pending' WHERE id=$1`, [smsId])).rejects.toMatchObject({ code: '23514' });   // trg_tms_guard
    const au = await inspect.query(`SELECT count(*)::int AS c FROM audit_log WHERE entity_id=$1 AND action='tenant_sender.disable'`, [smsId]);
    expect(au.rows[0].c).toBe(1);
  });
});
