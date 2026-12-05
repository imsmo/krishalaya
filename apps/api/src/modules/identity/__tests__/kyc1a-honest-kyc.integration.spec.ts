// modules/identity/__tests__/kyc1a-honest-kyc.integration.spec.ts · PC-56 KYC-1a · KYC, SAID TRULY — live.
//
// Real PG16 (the harness's fresh test database: every migration through 0254 + the seeds), every tenant-realm write as `kv_app` under
// RLS. Synthetic people only (the UIDAI sample test number, made-up UPI IDs). What this proves (brief §C, integration list):
//   1. E-2 · with `kyc_ekyc` OFF (as seeded) an eKYC start is refused by name — EKYC_NOT_OFFERED (switched_off) — and nothing is written;
//   2. E-1 · with no provider (production's `none`) a start is refused EKYC_NOT_OFFERED (no_provider);
//   3. E-3 · without a granted KYC consent (never given, or withdrawn) a start is refused EKYC_CONSENT_REQUIRED before any count or call;
//      with it, the session NAMES the consent; 0254 refuses a new session with no consent underneath (23514);
//   4. E-10 · the 4th start in one IST day is refused EKYC_DAILY_LIMIT, and the refusal is counted;
//   5. E-4 · an Aadhaar card IMAGE is refused — by the desk (AADHAAR_IMAGE_REFUSED) and by 0254 underneath (23514); so is an Aadhaar mask
//      that shows more than its last four;
//   6. E-6 · a bank add carrying a client vaultRef is refused BANK_VAULT_REF_FROM_CLIENT and writes nothing; a UPI ID is stored under the
//      server's own reference, unverified;
//   7. E-8 · a business-KYC profile cannot be reviewed by its own person (who is also its submitter) — the service, and 0254 underneath;
//   8. E-9 · a farmer verified on a land record ALONE is not settlement-eligible (the payout gate, the bank-account gate and
//      `kyc_role_effective_status` agree); with an identity added, all three open.
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { makeTenant, makeUser } from '../../../../test/helpers/fixtures';
import { allowFlags, grantKycConsent, addIdentityEvidence, addVerifiedDocument } from '../../../../test/helpers/kyc1a';
import { AppConfig } from '../../../core/config/app-config';
import { PgPoolProvider } from '../../../core/database/pg-pool.provider';
import { ShardRouter } from '../../../core/sharding/shard-router';
import { PgUnitOfWork } from '../../../core/database/unit-of-work.pg';
import { PgReadReplicaProvider } from '../../../core/database/read-replica.pg';
import { PgOutboxWriter } from '../../../core/outbox/outbox.writer.pg';
import { PgIdempotencyService } from '../../../core/idempotency/idempotency.service.pg';
import { AuditWriter } from '../../../core/audit/audit.writer';
import { UiMessageRepository } from '../../../core/i18n/ui-message.repository';
import { FlagsService } from '../../../core/feature-flags/flags.service';
import { InMemoryCacheService } from '../../../core/cache/cache.service.in-memory';
import { EkycService } from '../services/ekyc.service';
import { KycSpendService } from '../services/kyc-spend.service';
import { KycDeskService, DeskActor } from '../services/kyc-desk.service';
import { BankAccountService } from '../services/bank-account.service';
import { BusinessKycService } from '../services/business-kyc.service';
import { SandboxEkycProvider } from '../gateway/sandbox-ekyc.provider';
import { NotOfferedEkycProvider } from '../gateway/not-offered-ekyc.provider';
import { EkycSessionRepository } from '../repositories/ekyc-session.repository';
import { UserRepository } from '../repositories/user.repository';
import { KycDocumentRepository } from '../repositories/kyc-document.repository';
import { UserTenantRoleRepository } from '../repositories/user-tenant-role.repository';
import { ConsentRepository } from '../repositories/consent.repository';
import { BankAccountRepository } from '../repositories/bank-account.repository';
import { BusinessKycRepository } from '../repositories/business-kyc.repository';
import { VerificationTeamRepository } from '../repositories/verification-team.repository';
import { KycDeskReadModel } from '../read-models/kyc-desk.read-model';
import { PayoutRepository } from '../../payments/repositories/payout.repository';
import { kycVerdictFor } from '../../payments/domain/payout-kyc';
import { EkycConsentRequiredError, EkycDailyLimitError, EkycNotOfferedError, BankVaultRefFromClientError, BusinessKycReviewRefusedError } from '../domain/identity.errors';

const APP_URL = process.env.DATABASE_URL;
const ADMIN_URL = process.env.DATABASE_ADMIN_URL;
const run = APP_URL ? describe : describe.skip;
const TEST_AADHAAR = '999999990019';   // the UIDAI sample (Verhoeff-valid) test number — never a real person's

run('KYC-1a · KYC said truly (integration, real Postgres + RLS as kv_app)', () => {
  let pools: PgPoolProvider; let admin: Pool; let app: Pool; let uow: PgUnitOfWork; let replica: PgReadReplicaProvider;
  let restoreFlags: (() => Promise<void>) | undefined;
  let utrRepo: UserTenantRoleRepository; let payouts: PayoutRepository; let desk: KycDeskService;
  const tenantOn = randomUUID();   // `kyc_ekyc` allow-listed for this tenant only
  const tenantOff = randomUUID();  // the seeded state: OFF
  const deskAdmin = randomUUID();
  const actor = (userId: string, permissions: Set<string>): DeskActor => ({ userId, permissions, ip: '203.0.113.9', requestId: 'req-kyc1a' });

  const pgCode = async (p: Promise<unknown>) => { try { await p; return 'ok'; } catch (e) { return (e as { code?: string }).code ?? String(e); } };
  const refusalsOf = async (p: Promise<unknown>) => { try { await p; return ['ok']; } catch (e) { const d = (e as any).details?.refusals; return d ? d.map((r: any) => r.code ?? r) : [(e as any).code ?? String(e)]; } };
  async function asApp<T>(tenant: string, fn: (q: (sql: string, p?: unknown[]) => Promise<any>) => Promise<T>): Promise<T> {
    const c = await app.connect();
    try {
      await c.query('BEGIN'); await c.query(`SELECT set_config('app.tenant_id', $1, true)`, [tenant]);
      return await fn((sql, p) => c.query(sql, p as unknown[]));
    } finally { await c.query('ROLLBACK').catch(() => undefined); c.release(); }
  }
  const role = (u: string, code: string, t = tenantOn, kyc = 'none') => admin.query(
    `INSERT INTO user_tenant_roles (user_id, tenant_id, role_id, is_active, kyc_status) SELECT $1, $2, id, true, $4::kyc_status FROM roles WHERE code = $3`, [u, t, code, kyc]);
  const person = async () => { const u = randomUUID(); await makeUser(admin, u); return u; };
  const ekycWith = (provider: SandboxEkycProvider | NotOfferedEkycProvider) => new EkycService(
    uow, new PgOutboxWriter(), provider, new AuditWriter(pools), new EkycSessionRepository(replica as any), new UserRepository(replica as any),
    new KycDocumentRepository(replica as any), utrRepo, new FlagsService(pools, new InMemoryCacheService()), new ConsentRepository(replica as any), new KycSpendService(uow));
  const sessionsOf = async (u: string) => Number((await admin.query(`SELECT count(*) AS n FROM ekyc_sessions WHERE user_id=$1`, [u])).rows[0].n);
  const startsRow = async (u: string) => (await admin.query(`SELECT starts, refused FROM kyc_ekyc_daily_starts WHERE user_id=$1`, [u])).rows[0] ?? null;
  const media = async (t = tenantOn) => (await admin.query(
    `INSERT INTO media_assets (tenant_id, uploader_user_id, kind, s3_key, mime_type, bytes, sha256, scan_status)
     VALUES ($1, $2, 'image', $3, 'image/jpeg', 1200, repeat('a', 64), 'clean') RETURNING id`, [t, deskAdmin, `t/${randomUUID()}.jpg`])).rows[0].id as string;

  beforeAll(async () => {
    admin = new Pool({ connectionString: ADMIN_URL ?? APP_URL });
    app = new Pool({ connectionString: APP_URL });
    await makeTenant(admin, tenantOn, 'KYC1A-ON'); await makeTenant(admin, tenantOff, 'KYC1A-OFF');
    await makeUser(admin, deskAdmin); await role(deskAdmin, 'tenant_admin');
    restoreFlags = await allowFlags(admin, [tenantOn], ['kyc_ekyc']);
    const config = new AppConfig({ NODE_ENV: 'test', DATABASE_URL: APP_URL, JWT_ACCESS_SECRET: 'itest-secret-itest-secret', AUTH_HASH_PEPPER: 'itest-pepper-itest-pepper-32x!!', SHARD_COUNT: '1' });
    pools = new PgPoolProvider(config);
    const shards = new ShardRouter(config);
    uow = new PgUnitOfWork(pools, shards);
    replica = new PgReadReplicaProvider(pools, shards);
    utrRepo = new UserTenantRoleRepository(replica as any);
    payouts = new PayoutRepository(replica as any);
    const fakeMedia = { getDownloadUrl: async (_t: string, _a: unknown, mediaId: string) => ({ mediaId, url: `https://signed.example/${mediaId}`, expiresInSec: 900 }) };
    desk = new KycDeskService(uow, new PgOutboxWriter(), new AuditWriter(pools), new PgIdempotencyService(pools), new KycDocumentRepository(replica as any), utrRepo,
      new KycDeskReadModel(replica as any), new UiMessageRepository(replica as never), fakeMedia as any, new VerificationTeamRepository(replica as any));
  }, 60000);

  afterAll(async () => { await restoreFlags?.(); await pools?.onModuleDestroy(); await admin?.end(); await app?.end(); });

  it('E-2 · `kyc_ekyc` OFF (as seeded) → EKYC_NOT_OFFERED (switched_off); no session, nothing counted', async () => {
    const u = await person(); await role(u, 'worker', tenantOff); await grantKycConsent(admin, u);
    const e = await ekycWith(new SandboxEkycProvider()).start(tenantOff, u, { docType: 'aadhaar', idNumber: TEST_AADHAAR }).catch((x) => x);
    expect(e).toBeInstanceOf(EkycNotOfferedError);
    expect([e.code, e.httpStatus, e.details]).toEqual(['EKYC_NOT_OFFERED', 503, { reason: 'switched_off' }]);
    expect([await sessionsOf(u), await startsRow(u)]).toEqual([0, null]);
    // kyc_ekyc reads enabled only because THIS spec allow-listed one tenant (rollout 0); kyc_bank_validation is as seeded: OFF
    expect((await admin.query(`SELECT key, is_enabled, rollout_pct FROM feature_flags WHERE key IN ('kyc_ekyc','kyc_bank_validation') ORDER BY key`)).rows)
      .toEqual([{ key: 'kyc_bank_validation', is_enabled: false, rollout_pct: 100 }, { key: 'kyc_ekyc', is_enabled: true, rollout_pct: 0 }]);
  });

  it('E-1 · no provider (production\'s `none`) → EKYC_NOT_OFFERED (no_provider), typed; nothing written', async () => {
    const u = await person(); await role(u, 'worker'); await grantKycConsent(admin, u);
    const e = await ekycWith(new NotOfferedEkycProvider()).start(tenantOn, u, { docType: 'aadhaar', idNumber: TEST_AADHAAR }).catch((x) => x);
    expect(e).toBeInstanceOf(EkycNotOfferedError);
    expect([e.code, e.details]).toEqual(['EKYC_NOT_OFFERED', { reason: 'no_provider' }]);
    expect([await sessionsOf(u), await startsRow(u)]).toEqual([0, null]);
  });

  it('E-3 · no consent, or a withdrawn one → EKYC_CONSENT_REQUIRED before anything is counted or called; with it, the session names it', async () => {
    const svc = ekycWith(new SandboxEkycProvider());
    const u = await person(); await role(u, 'worker');
    const e1 = await svc.start(tenantOn, u, { docType: 'aadhaar', idNumber: TEST_AADHAAR }).catch((x) => x);
    expect(e1).toBeInstanceOf(EkycConsentRequiredError);
    expect([e1.code, e1.httpStatus, e1.details]).toEqual(['EKYC_CONSENT_REQUIRED', 403, { purposeCode: 'kyc_identity_verification' }]);
    await grantKycConsent(admin, u, true); await grantKycConsent(admin, u, false);   // granted, then withdrawn: the latest decision rules
    await expect(svc.start(tenantOn, u, { docType: 'aadhaar', idNumber: TEST_AADHAAR })).rejects.toBeInstanceOf(EkycConsentRequiredError);
    expect([await sessionsOf(u), await startsRow(u)]).toEqual([0, null]);
    const consentId = await grantKycConsent(admin, u, true);
    const s = await svc.start(tenantOn, u, { docType: 'aadhaar', idNumber: TEST_AADHAAR });
    expect((await admin.query(`SELECT consent_id, provider_code FROM ekyc_sessions WHERE id=$1`, [s.id])).rows[0]).toEqual({ consent_id: consentId, provider_code: 'sandbox' });
    // underneath: 0254 refuses a NEW session with no consent named, and the generic 'http' adapter as its vendor
    const noConsent = await asApp(tenantOn, (q) => pgCode(q(
      `INSERT INTO ekyc_sessions (tenant_id, user_id, doc_type, provider_code, provider_ref, masked_id, last4, status, expires_at)
       VALUES ($1, $2, 'aadhaar', 'sandbox', 'ref-x', 'XXXXXXXX0019', '0019', 'failed', now() + interval '10 minutes')`, [tenantOn, u])));
    expect(noConsent).toBe('23514');
    const httpVendor = await asApp(tenantOn, (q) => pgCode(q(
      `INSERT INTO ekyc_sessions (tenant_id, user_id, doc_type, provider_code, provider_ref, masked_id, last4, status, expires_at, consent_id)
       VALUES ($1, $2, 'aadhaar', 'http', 'ref-y', 'XXXXXXXX0019', '0019', 'failed', now() + interval '10 minutes', $3)`, [tenantOn, u, consentId])));
    expect(httpVendor).toBe('23514');
  });

  it('E-10 · three starts a day; the 4th → EKYC_DAILY_LIMIT (429), counted as refused; no 4th session', async () => {
    const svc = ekycWith(new SandboxEkycProvider());
    const u = await person(); await role(u, 'worker'); await grantKycConsent(admin, u);
    for (let i = 0; i < 3; i++) await svc.start(tenantOn, u, { docType: i === 1 ? 'pan' : 'aadhaar', idNumber: i === 1 ? 'ABCDE1234F' : TEST_AADHAAR });
    const before = await sessionsOf(u);
    const e = await svc.start(tenantOn, u, { docType: 'aadhaar', idNumber: TEST_AADHAAR }).catch((x) => x);
    expect(e).toBeInstanceOf(EkycDailyLimitError);
    expect([e.code, e.httpStatus, e.details]).toEqual(['EKYC_DAILY_LIMIT', 429, { limit: 3 }]);
    expect(await startsRow(u)).toEqual({ starts: 3, refused: 1 });
    expect(await sessionsOf(u)).toBe(before);
    // the limit is DATA (money_path) and the day is IST
    const s = (await admin.query(`SELECT key, risk_class FROM setting_definitions WHERE key = 'kyc.max_ekyc_starts_per_user_per_day'`)).rows[0];
    expect(s).toEqual({ key: 'kyc.max_ekyc_starts_per_user_per_day', risk_class: 'money_path' });
    expect((await admin.query(`SELECT kv_platform_setting('kyc.budget_timezone') AS v, kv_platform_setting('kyc.daily_cap_paise') AS c`)).rows[0]).toEqual({ v: 'Asia/Kolkata', c: null });
  });

  it('E-4 · an Aadhaar card IMAGE is refused by the desk and by 0254 underneath; so is a mask showing more than the last four', async () => {
    const u = await person(); await role(u, 'worker');
    const perms = new Set<string>((await admin.query(`SELECT rp.permission_code AS p FROM role_permissions rp JOIN roles r ON r.id = rp.role_id WHERE r.code = 'tenant_admin'`)).rows.map((r) => r.p));
    const m = await media();
    expect(await refusalsOf(desk.submit(tenantOn, actor(deskAdmin, perms), { subjectKind: 'user', userId: u, docTypeCode: 'aadhaar', mediaId: m }, randomUUID())))
      .toEqual(['AADHAAR_IMAGE_REFUSED']);
    expect(await refusalsOf(desk.submit(tenantOn, actor(deskAdmin, perms), { subjectKind: 'user', userId: u, docTypeCode: 'aadhaar', mediaId: m, docNoMasked: '1234XXXX5678' }, randomUUID())))
      .toEqual(['AADHAAR_IMAGE_REFUSED', 'DOC_NO_NOT_MASKED']);
    expect(Number((await admin.query(`SELECT count(*) AS n FROM kyc_documents WHERE user_id=$1`, [u])).rows[0].n)).toBe(0);
    const ins = (mediaId: string | null, masked: string | null) => asApp(tenantOn, (q) => pgCode(q(
      `INSERT INTO kyc_documents (tenant_id, subject_kind, user_id, doc_type_id, media_id, doc_no_masked, status, verify_method, submitted_by, last_decision)
       SELECT $1, 'user', $2, lv.id, $3, $4, 'pending', 'manual', $2, 'submit'
         FROM lookup_values lv WHERE lv.type_code='doc_type' AND lv.code='aadhaar' AND lv.tenant_id IS NULL ORDER BY lv.created_at LIMIT 1`, [tenantOn, u, mediaId, masked])));
    expect(await ins(m, null)).toBe('23514');
    expect(await ins(null, '1234XXXX5678')).toBe('23514');
    expect(await ins(null, 'XXXXXXXX5678')).toBe('ok');   // last four only, no image — the shape an identity check leaves
    // lead QA: the rule also holds on UPDATE (even for the owner role) — no image attached later, no mask widened later
    const upd = (sql: string, params: unknown[]) => admin.query(sql, params).then((r) => (r.rowCount === 1 ? 'ok' : `rows:${r.rowCount}`), (e: { code?: string }) => e.code ?? 'err');
    const row = (await admin.query(
      `INSERT INTO kyc_documents (tenant_id, subject_kind, user_id, doc_type_id, media_id, doc_no_masked, status, verify_method, submitted_by, last_decision)
       SELECT $1, 'user', $2, lv.id, NULL, 'XXXXXXXX5678', 'pending', 'manual', $2, 'submit'
         FROM lookup_values lv WHERE lv.type_code='doc_type' AND lv.code='aadhaar' AND lv.tenant_id IS NULL ORDER BY lv.created_at LIMIT 1 RETURNING id`, [tenantOn, u])).rows[0].id;
    expect(await upd(`UPDATE kyc_documents SET media_id = $1 WHERE id = $2`, [m, row])).toBe('23514');
    expect(await upd(`UPDATE kyc_documents SET doc_no_masked = '1234XXXX5678' WHERE id = $1`, [row])).toBe('23514');
    expect(await upd(`UPDATE kyc_documents SET doc_no_masked = NULL WHERE id = $1`, [row])).toBe('ok');   // de-identifying always passes (erasure)
  });

  it('E-6 · a bank add with a client vaultRef → BANK_VAULT_REF_FROM_CLIENT, nothing written; a UPI ID gets the server\'s reference, unverified', async () => {
    const u = await person(); await role(u, 'worker', tenantOn, 'verified'); await addIdentityEvidence(admin, tenantOn, u);
    const tokeniser = { tokeniseBank: jest.fn() };
    const svc = new BankAccountService(uow, tokeniser as any, new AuditWriter(pools), new BankAccountRepository(replica as any), utrRepo);
    for (const dto of [
      { accountKind: 'upi', upiId: 'test.worker@upi', vaultRef: 'fa_chosen_by_client', isPrimary: true },
      { accountKind: 'bank', ifsc: 'TEST0000001', accountLast4: '0001', vaultRef: 'fa_chosen_by_client', isPrimary: true },
    ]) {
      await expect(svc.add(tenantOn, u, dto as any)).rejects.toBeInstanceOf(BankVaultRefFromClientError);
    }
    expect(Number((await admin.query(`SELECT count(*) AS n FROM bank_accounts WHERE user_id=$1`, [u])).rows[0].n)).toBe(0);
    expect(tokeniser.tokeniseBank).not.toHaveBeenCalled();
    await svc.add(tenantOn, u, { accountKind: 'upi', upiId: 'Test.Worker@UPI', isPrimary: true } as any);
    const row = (await admin.query(`SELECT vault_ref, upi_id, penny_verified_at FROM bank_accounts WHERE user_id=$1`, [u])).rows[0];
    expect(row).toEqual({ vault_ref: 'upi:test.worker@upi', upi_id: 'Test.Worker@UPI', penny_verified_at: null });
  });

  it('E-8 · a business-KYC profile cannot be reviewed by its own person / submitter — the service, and 0254 underneath', async () => {
    const buyer = await person(); await role(buyer, 'customer');
    const svc = new BusinessKycService(uow, new AuditWriter(pools), new BusinessKycRepository(replica as any));
    const p = await svc.submit(tenantOn, buyer, { businessType: 'trader', legalName: 'Test Trading Co', pan: 'ABCDE1234F', docMediaIds: [] } as any, null);
    const id = (p as any).id ?? (await admin.query(`SELECT id FROM business_kyc_profiles WHERE tenant_id=$1 AND user_id=$2`, [tenantOn, buyer])).rows[0].id;
    const e = await svc.review(tenantOn, buyer, id, { decision: 'verify' } as any, null).catch((x) => x);
    expect(e).toBeInstanceOf(BusinessKycReviewRefusedError);
    expect([e.code, e.details]).toEqual(['BUSINESS_KYC_REVIEW_REFUSED', { refusals: ['OWN_PROFILE', 'MAKER_IS_CHECKER'] }]);
    expect((await admin.query(`SELECT status::text AS s FROM business_kyc_profiles WHERE id=$1`, [id])).rows[0].s).toBe('pending');
    const direct = await asApp(tenantOn, (q) => pgCode(q(`UPDATE business_kyc_profiles SET status='verified', reviewed_by=$2, reviewed_at=now() WHERE id=$1`, [id, buyer])));
    expect(direct).toBe('23514');
    const checker = await person(); await role(checker, 'tenant_admin');
    await expect(svc.review(tenantOn, checker, id, { decision: 'verify' } as any, null)).resolves.toBeTruthy();
  });

  it('E-9 · a farmer verified on a land record ALONE is not settlement-eligible; with an identity added, every gate opens', async () => {
    const f = await person(); await role(f, 'farmer', tenantOn, 'verified');
    await addVerifiedDocument(admin, tenantOn, f, 'land_record', deskAdmin);
    const settlement = () => uow.run(tenantOn, async (tx) => kycVerdictFor(await payouts.rolesForPurpose(tx, 'settlement'), await payouts.callerRoleKyc(tx, tenantOn, f)));
    const effective = async () => (await admin.query(`SELECT kyc_role_effective_status($1, $2, 'farmer', 'verified') AS s, kyc_role_has_valid_document($1, $2, 'farmer') AS v`, [tenantOn, f])).rows[0];
    expect(await effective()).toEqual({ s: 'pending', v: false });
    expect(await settlement()).toMatchObject({ allowed: false, decidingRole: 'farmer', decidingStatus: 'pending' });
    expect(await utrRepo.callerKycVerified(tenantOn, f)).toBe(false);
    await addIdentityEvidence(admin, tenantOn, f);
    expect(await effective()).toEqual({ s: 'verified', v: true });
    expect(await settlement()).toMatchObject({ allowed: true, decidingRole: 'farmer' });
    expect(await utrRepo.callerKycVerified(tenantOn, f)).toBe(true);
  });
});
