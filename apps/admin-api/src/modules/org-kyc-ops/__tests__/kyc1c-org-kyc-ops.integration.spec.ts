// apps/admin-api/src/modules/org-kyc-ops/__tests__/kyc1c-org-kyc-ops.integration.spec.ts · PC-56 KYC-1c (founder D-10)
// REAL Postgres (schema apps/api builds, 0256). The service runs as kv_admin when KV_ADMIN_URL is set (the 0256 column grants are then
// exercised), otherwise on DATABASE_ADMIN_URL. Proves:
//   • an organisation's two required documents (registration, organisation PAN): operator A reveals + requests; A CANNOT approve (409,
//     and the database refuses one person in both roles for any future caller); B reveals + approves → the document is verified;
//   • once both are verified, kyc_organisation_status reads verified — the go-live `payouts` step is no longer blocked on `kyc`;
//   • every reveal is a decision row (via platform) AND an audit row; a reject carries its coded ground;
//   • no platform decision without a second operator: a direct status write with no checker is refused by trigger.
// Its own tenant and users (makeTenant / makeUser). Runs only when DATABASE_ADMIN_URL is set.
import { randomUUID, createHash } from 'node:crypto';
import { Pool } from 'pg';
import { AdminConfig } from '../../../core/config/admin-config';
import { AdminPool } from '../../../core/database/admin-pool';
import { AdminAuditWriter } from '../../../core/audit/admin-audit.writer';
import { AdminObjectStore } from '../../../core/media/admin-object-store';
import { SecondPersonRequiredError } from '../../../core/approval/two-person-rule';
import { OrgKycOpsRepository } from '../repositories/org-kyc-ops.repository';
import { OrgKycOpsService } from '../services/org-kyc-ops.service';
import { OrgKycRefusedError } from '../domain/org-kyc-ops.state';
import { goLiveSteps } from '../../../../../api/src/modules/tenancy/domain/go-live';
import { makeTenant, makeUser } from '../../../../test/integration-fixtures';

const APP_URL = process.env.DATABASE_ADMIN_URL ?? process.env.DATABASE_URL;
const SVC_URL = process.env.KV_ADMIN_URL ?? APP_URL;
const run = APP_URL ? describe : describe.skip;

const actorOf = (userId: string) => ({ userId, roles: ['platform_tenant_ops'], amr: ['hwk'], authTimeSec: Math.floor(Date.now() / 1000), sessionId: '',
  permissions: new Set(['tenant.manage', 'tenant.read']), ip: '10.0.0.1', requestId: 'itest' } as any);
const WHY = 'matching the registration against the registrar listing';

run('org-kyc-ops (integration, real Postgres — two operators certify an organisation)', () => {
  let pool: AdminPool; let inspect: Pool; let svc: OrgKycOpsService;
  let tenantId = ''; let submitter = ''; let regDoc = ''; let panDoc = ''; let gstDoc = '';
  const A = actorOf(randomUUID()); const B = actorOf(randomUUID());

  async function orgDoc(code: string): Promise<string> {
    const media = (await inspect.query(
      `INSERT INTO media_assets (tenant_id, uploader_user_id, kind, s3_key, mime_type, bytes, sha256)
       VALUES ($1, $2, 'document', $3, 'application/pdf', 1024, $4) RETURNING id`,
      [tenantId, submitter, `itest/${tenantId}/${code}-${randomUUID()}.pdf`, createHash('sha256').update(randomUUID()).digest('hex')])).rows[0].id;
    return (await inspect.query(
      `INSERT INTO kyc_documents (tenant_id, subject_kind, organisation_id, doc_type_id, media_id, submitted_by, status)
       SELECT $1, 'organisation', $1, lv.id, $2, $3, 'pending' FROM lookup_values lv
        WHERE lv.type_code = 'doc_type' AND lv.code = $4 AND lv.tenant_id IS NULL LIMIT 1 RETURNING id`,
      [tenantId, media, submitter, code])).rows[0].id;
  }

  beforeAll(async () => {
    const config = new AdminConfig({ NODE_ENV: 'test', DATABASE_ADMIN_URL: SVC_URL, ADMIN_JWT_SECRET: 's'.repeat(40),
      MEDIA_BUCKET: 'kv-itest-media', MEDIA_ACCESS_KEY_ID: 'AKIDITESTSYNTHETIC', MEDIA_SECRET_ACCESS_KEY: 'itest-synthetic-secret',
      MEDIA_ENDPOINT: 'http://127.0.0.1:9', MEDIA_FORCE_PATH_STYLE: 'true' });
    pool = new AdminPool(config);
    svc = new OrgKycOpsService(pool, new AdminAuditWriter(pool), new OrgKycOpsRepository(pool), new AdminObjectStore(config));
    inspect = new Pool({ connectionString: APP_URL });
    tenantId = await makeTenant(inspect);
    submitter = await makeUser(inspect);
    regDoc = await orgDoc('society_registration');
    panDoc = await orgDoc('pan_org');
    gstDoc = await orgDoc('gst_cert');
  }, 30000);

  afterAll(async () => { await inspect?.end(); await pool?.onModuleDestroy(); });

  const orgVerified = async () => (await inspect.query(`SELECT verified FROM kyc_organisation_status($1)`, [tenantId])).rows[0].verified as boolean;
  const payoutsBlockedBy = async () => {
    const steps = goLiveSteps({ kycVerified: await orgVerified() } as never);
    return steps.find((s) => s.key === 'payouts')?.blockedBy ?? null;
  };

  it('the queue lists the organisation\'s pending documents (never a person\'s)', async () => {
    const rows = await svc.list({ status: 'pending', tenantId, limit: 10 } as any);
    expect(rows.map((r) => r.id).sort()).toEqual([regDoc, panDoc, gstDoc].sort());
    expect(rows.every((r) => r.subjectKind === 'organisation' && r.hasScan)).toBe(true);
  });

  it('before: not verified, go-live payouts blocked on kyc', async () => {
    expect(await orgVerified()).toBe(false);
    expect(await payoutsBlockedBy()).toBe('kyc');
  });

  it('A cannot request without opening the evidence; reveal = signed link + decision row + audit row', async () => {
    await expect(svc.request(A, regDoc, { act: 'verify' } as any)).rejects.toBeInstanceOf(OrgKycRefusedError);
    const r = await svc.reveal(A, regDoc, WHY);
    expect(r.url).toMatch(/^http:\/\/127\.0\.0\.1:9\/kv-itest-media\/itest\//);
    expect(r.url).toContain('X-Amz-Signature=');
    const d = await inspect.query(`SELECT act, via, decided_by_admin, decided_by, note FROM kyc_document_decisions WHERE document_id=$1`, [regDoc]);
    expect(d.rows).toEqual([{ act: 'reveal', via: 'platform', decided_by_admin: A.userId, decided_by: null, note: WHY }]);
    const au = await inspect.query(`SELECT count(*)::int AS c FROM audit_log WHERE entity_id=$1 AND action='org_kyc.reveal' AND actor_user_id=$2`, [regDoc, A.userId]);
    expect(au.rows[0].c).toBe(1);
  });

  it('A requests verify; A cannot approve it; B (after opening) approves → verified', async () => {
    await svc.request(A, regDoc, { act: 'verify' } as any);
    await expect(svc.approve(A, regDoc, 'self approve')).rejects.toBeInstanceOf(SecondPersonRequiredError);
    await expect(svc.approve(B, regDoc, 'without looking')).rejects.toBeInstanceOf(OrgKycRefusedError);   // EVIDENCE_NOT_OPENED
    expect((await inspect.query(`SELECT status::text FROM kyc_documents WHERE id=$1`, [regDoc])).rows[0].status).toBe('pending');
    await svc.reveal(B, regDoc, WHY);
    const done = await svc.approve(B, regDoc, 'registration confirmed by a second look');
    expect(done!.status).toBe('verified');
    const row = (await inspect.query(`SELECT status::text, reviewed_by, platform_requested_by, platform_decided_by, reviewed_at FROM kyc_documents WHERE id=$1`, [regDoc])).rows[0];
    expect(row).toMatchObject({ status: 'verified', reviewed_by: null, platform_requested_by: A.userId, platform_decided_by: B.userId });
    expect(row.reviewed_at).not.toBeNull();
    const acts = (await inspect.query(`SELECT act, decided_by_admin FROM kyc_document_decisions WHERE document_id=$1 ORDER BY decided_at, id`, [regDoc])).rows;
    expect(acts).toEqual([{ act: 'reveal', decided_by_admin: A.userId }, { act: 'reveal', decided_by_admin: B.userId }, { act: 'verify', decided_by_admin: B.userId }]);
    // one required document is not enough
    expect(await orgVerified()).toBe(false);
  });

  it('the second required document → the organisation is verified → go-live payouts no longer blocked on kyc', async () => {
    await svc.reveal(B, panDoc, WHY);
    await svc.request(B, panDoc, { act: 'verify' } as any);           // the roles can swap: B makes, A checks
    await svc.reveal(A, panDoc, WHY);
    await svc.approve(A, panDoc, 'PAN matches the registration');
    expect(await orgVerified()).toBe(true);
    expect(await payoutsBlockedBy()).toBeNull();
  });

  it('a reject carries its coded ground through to the document and the decision', async () => {
    await svc.reveal(A, gstDoc, WHY);
    await svc.request(A, gstDoc, { act: 'reject', reasonCode: 'gstin_not_matching', note: 'certificate names another trader' } as any);
    await svc.reveal(B, gstDoc, WHY);
    await svc.approve(B, gstDoc, 'agree — different GSTIN');
    const d = (await inspect.query(`SELECT status::text, reason_code, reject_reason FROM kyc_documents WHERE id=$1`, [gstDoc])).rows[0];
    expect(d).toEqual({ status: 'rejected', reason_code: 'gstin_not_matching', reject_reason: 'certificate names another trader' });
    const k = (await inspect.query(`SELECT reason_code FROM kyc_document_decisions WHERE document_id=$1 AND act='reject'`, [gstDoc])).rows[0];
    expect(k.reason_code).toBe('gstin_not_matching');
  });

  it('the database refuses one person in both roles, and a platform status write with no checker (any future caller)', async () => {
    const doc = await orgDoc('bank_proof');
    const same = randomUUID();
    await expect(inspect.query(
      `UPDATE kyc_documents SET platform_requested_by=$2, platform_requested_at=now(), platform_requested_act='verify', platform_decided_by=$2,
              status='verified', reviewed_at=now() WHERE id=$1`, [doc, same])).rejects.toMatchObject({ code: '23514' });
    await expect(inspect.query(`UPDATE kyc_documents SET status='verified', reviewed_at=now() WHERE id=$1`, [doc]))
      .rejects.toMatchObject({ code: '23514' });
  });
});
