// modules/identity/__tests__/ekyc-cycle.integration.spec.ts
// REAL end-to-end proof of the eKYC flow against a live Postgres (concrete UoW + RLS + outbox + audit), using the in-process
// SandboxEkycProvider. PC-56 KYC-1b (E-1, D-6): the flow is DigiLocker-shaped — no Aadhaar number and no OTP pass through the app.
// It proves the security-critical contract:
//   1. start(aadhaar) → a session `redirected`, bound to the consent, holding only the HASH of the redirect nonce — no id material;
//   2. a signed callback is a hint; the SERVER's own fetch verifies → users.aadhaar_vault_ref (an opaque `sandbox:<ref>`) + last-4,
//      a VERIFIED kyc_documents row (no media), an audit row + outbox event IN-TX;
//   3. anti-IDOR: another user cannot complete the first user's session (404, no enumeration);
//   4. a declined check fails and never sets a vault ref;
//   5. no raw PAN and no nonce appear in users / ekyc_sessions / kyc_documents / audit_log / outbox.
// Requires DATABASE_URL (kv_app role). Schema+seeds come from the real db/migrations+seeds via global setup.
import { createHash, randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { makeTenant, makeUser } from '../../../../test/helpers/fixtures';
import { AppConfig } from '../../../core/config/app-config';
import { PgPoolProvider } from '../../../core/database/pg-pool.provider';
import { ShardRouter } from '../../../core/sharding/shard-router';
import { PgUnitOfWork } from '../../../core/database/unit-of-work.pg';
import { PgReadReplicaProvider } from '../../../core/database/read-replica.pg';
import { PgOutboxWriter } from '../../../core/outbox/outbox.writer.pg';
import { AuditWriter } from '../../../core/audit/audit.writer';
import { EkycService } from '../services/ekyc.service';
import { SandboxEkycProvider, SANDBOX_LAST4 } from '../gateway/sandbox-ekyc.provider';
import { EkycSessionRepository } from '../repositories/ekyc-session.repository';
import { UserRepository } from '../repositories/user.repository';
import { KycDocumentRepository } from '../repositories/kyc-document.repository';
import { UserTenantRoleRepository } from '../repositories/user-tenant-role.repository';
import { EkycSessionNotFoundError, IdentityCallbackRefusedError } from '../domain/identity.errors';
import { FlagsService } from '../../../core/feature-flags/flags.service';
import { InMemoryCacheService } from '../../../core/cache/cache.service.in-memory';
import { ConsentRepository } from '../repositories/consent.repository';
import { KycSpendService } from '../services/kyc-spend.service';
import { allowFlags, grantKycConsent } from '../../../../test/helpers/kyc1a';

const APP_URL = process.env.DATABASE_URL;
const ADMIN_URL = process.env.DATABASE_ADMIN_URL;
const run = APP_URL ? describe : describe.skip;

// synthetic, and UNIQUE to this spec: a PAN is embedded in every GSTIN, so the shared sample 'ABCDE1234F' (inside other specs'
// synthetic GSTIN '29ABCDE1234F1Z5', legitimately audited by the tenant profile) would make the whole-table scans below order-dependent.
const RAW_PAN = 'QZXPK7391M';

run('eKYC cycle (integration, real Postgres + RLS, sandbox provider)', () => {
  let pools: PgPoolProvider;
  let inspect: Pool;
  let svc: EkycService;
  const sandbox = new SandboxEkycProvider();
  const refOf = async (id: string) => String((await inspect.query(`SELECT provider_ref FROM ekyc_sessions WHERE id=$1`, [id])).rows[0].provider_ref);
  const tenant = randomUUID();
  const userId = randomUUID();
  const otherUser = randomUUID();
  let restoreFlags: (() => Promise<void>) | undefined;
  let consentId = '';

  beforeAll(async () => {
    const a = new Pool({ connectionString: ADMIN_URL ?? APP_URL });
    await makeTenant(a, tenant, 'EKYC');
    await makeUser(a, userId); await makeUser(a, otherUser);
    // PC-56 KYC-1a: eKYC ships OFF (`kyc_ekyc`) and needs the KYC consent first — this spec's subject IS the eKYC path, so its own
    // tenant is allow-listed and both people agreed to the notice.
    consentId = await grantKycConsent(a, userId); await grantKycConsent(a, otherUser);
    await a.end();

    const config = new AppConfig({ NODE_ENV: 'test', DATABASE_URL: APP_URL, JWT_ACCESS_SECRET: 'itest-secret-itest-secret', AUTH_HASH_PEPPER: 'itest-pepper-itest-pepper-32x!!', SHARD_COUNT: '1' });
    pools = new PgPoolProvider(config);
    const shards = new ShardRouter(config);
    const uow = new PgUnitOfWork(pools, shards);
    const replica = new PgReadReplicaProvider(pools, shards);
    svc = new EkycService(
      uow, new PgOutboxWriter(), sandbox, new AuditWriter(pools),
      new EkycSessionRepository(replica as any), new UserRepository(replica as any),
      new KycDocumentRepository(replica as any), new UserTenantRoleRepository(replica as any),
      new FlagsService(pools, new InMemoryCacheService()), new ConsentRepository(replica as any), new KycSpendService(uow),
    );
    // PC-56 TEST-1: the assertion reads run as the OWNER. As kv_app with no `app.tenant_id` they were hidden by RLS — the session and
    // KYC rows read back as nothing, and "the raw Aadhaar appears in no table" passed vacuously because no row was visible to search.
    inspect = new Pool({ connectionString: ADMIN_URL ?? APP_URL });
    restoreFlags = await allowFlags(inspect, [tenant], ['kyc_ekyc']);
  }, 30000);

  afterAll(async () => {
    await restoreFlags?.();
    await pools?.onModuleDestroy(); await inspect?.end();
  });

  it('start → redirected: bound to the consent and the vendor, only the nonce HASH stored, no id material', async () => {
    const started = await svc.start(tenant, userId, { docType: 'aadhaar' });
    expect(started.status).toBe('redirected');
    const nonce = new URL(started.redirectUrl).searchParams.get('state')!;
    const row = (await inspect.query(
      `SELECT masked_id, last4, provider_ref, status, flow, consent_id, provider_code, encode(state_hash,'hex') AS h, redirected_at IS NOT NULL AS r
         FROM ekyc_sessions WHERE id=$1`, [started.id])).rows[0];
    expect(row).toMatchObject({ masked_id: null, last4: null, status: 'redirected', flow: 'digilocker', consent_id: consentId, provider_code: 'sandbox', r: true });
    expect(row.h).toBe(createHash('sha256').update(nonce).digest('hex'));
    expect(JSON.stringify(row)).not.toContain(nonce);
  });

  it('signed callback → the SERVER fetches → vault ref + last-4 on the user, a verified KYC doc, audit + outbox in-tx', async () => {
    const started = await svc.start(tenant, userId, { docType: 'aadhaar' });
    const ref = await refOf(started.id);
    const raw = JSON.stringify({ session_ref: ref });
    expect(await svc.callback('sandbox', raw, { 'x-sandbox-signature': sandbox.signCallback(raw) })).toEqual({ ok: true, status: 'verified' });

    const u = await inspect.query(`SELECT aadhaar_vault_ref, aadhaar_last4 FROM users WHERE id=$1`, [userId]);
    expect(u.rows[0]).toEqual({ aadhaar_vault_ref: `sandbox:${ref}`, aadhaar_last4: SANDBOX_LAST4 });
    const s = (await inspect.query(`SELECT status, last4, masked_id, name_match, callback_at IS NOT NULL AS cb FROM ekyc_sessions WHERE id=$1`, [started.id])).rows[0];
    expect(s).toEqual({ status: 'verified', last4: SANDBOX_LAST4, masked_id: `XXXXXXXX${SANDBOX_LAST4}`, name_match: true, cb: true });

    const doc = await inspect.query(`SELECT status, verify_method, media_id FROM kyc_documents WHERE user_id=$1 AND tenant_id=$2 ORDER BY created_at DESC LIMIT 1`, [userId, tenant]);
    expect(doc.rows[0]).toEqual({ status: 'verified', verify_method: 'ekyc:sandbox', media_id: null });

    const aud = await inspect.query(`SELECT count(*)::int n FROM audit_log WHERE entity_type='ekyc_session' AND entity_id=$1 AND action='identity.ekyc.verified'`, [started.id]);
    expect(aud.rows[0].n).toBe(1);
    const evt = await inspect.query(`SELECT count(*)::int n FROM outbox_events WHERE event_type='identity.ekyc_verified' AND aggregate_id=$1`, [started.id]);
    expect(evt.rows[0].n).toBe(1);
  });

  it('a callback with a wrong signature is refused and the session is untouched', async () => {
    const started = await svc.start(tenant, otherUser, { docType: 'aadhaar' });
    const raw = JSON.stringify({ session_ref: await refOf(started.id) });
    await expect(svc.callback('sandbox', raw, { 'x-sandbox-signature': '0'.repeat(64) })).rejects.toBeInstanceOf(IdentityCallbackRefusedError);
    expect((await inspect.query(`SELECT status FROM ekyc_sessions WHERE id=$1`, [started.id])).rows[0].status).toBe('redirected');
  });

  it('anti-IDOR: a different user cannot complete someone else\'s session (404)', async () => {
    const started = await svc.start(tenant, userId, { docType: 'aadhaar' });
    await expect(svc.complete(tenant, otherUser, started.id)).rejects.toBeInstanceOf(EkycSessionNotFoundError);
  });

  it('a declined check fails and the user\'s Aadhaar vault ref stays unset', async () => {
    const started = await svc.start(tenant, otherUser, { docType: 'aadhaar' });
    sandbox.failNext(await refOf(started.id));
    expect(await svc.complete(tenant, otherUser, started.id)).toMatchObject({ status: 'failed', failureReason: 'declined' });
    const u = await inspect.query(`SELECT aadhaar_vault_ref FROM users WHERE id=$1`, [otherUser]);
    expect(u.rows[0].aadhaar_vault_ref).toBeNull();
  });

  it('PAN (synchronous): masked + last-4 only; the raw PAN appears in NO persisted table (users/sessions/kyc/audit/outbox)', async () => {
    const v = await svc.verifyPan(tenant, otherUser, { pan: RAW_PAN });
    expect([v.status, v.maskedId]).toEqual(['verified', 'QXXXX7391M']);
    for (const q of [
      `SELECT count(*)::int n FROM ekyc_sessions WHERE masked_id LIKE '%${RAW_PAN}%' OR provider_ref LIKE '%${RAW_PAN}%'`,
      `SELECT count(*)::int n FROM users WHERE aadhaar_vault_ref LIKE '%${RAW_PAN}%' OR pan_vault_ref LIKE '%${RAW_PAN}%'`,
      `SELECT count(*)::int n FROM kyc_documents WHERE doc_no_masked LIKE '%${RAW_PAN}%'`,
      `SELECT count(*)::int n FROM audit_log WHERE new_value::text LIKE '%${RAW_PAN}%'`,
      `SELECT count(*)::int n FROM outbox_events WHERE payload::text LIKE '%${RAW_PAN}%'`,
    ]) {
      const r = await inspect.query(q);
      expect(r.rows[0].n).toBe(0);
    }
  });
});
