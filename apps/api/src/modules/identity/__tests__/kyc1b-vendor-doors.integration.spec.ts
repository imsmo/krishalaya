// modules/identity/__tests__/kyc1b-vendor-doors.integration.spec.ts · PC-56 KYC-1b · §C INTEGRATION (real Postgres + RLS + 0255).
//
// Stub vendors on 127.0.0.1 only (test/helpers/kyc1b-stubs.ts); every id, name and number is synthetic.
//   1. add a bank account → the ₹1 check is CREATED at the RazorpayX stub (documented request) → the SIGNED webhook
//      (fund_account.validation.completed) on the existing payout path → penny_verified_at + a `match` → the payout batch's pre-flight
//      counts the payee (it did not before);
//   2. a wrong webhook signature is refused and changes nothing;
//   3. a name mismatch is NOT verified; the manual decision needs a DIFFERENT person (the service and 0255's trigger both say so);
//   4. the switch `kyc_bank_validation` OFF → no FAV call at all, the gate says BANK_NOT_VERIFIED · switched_off;
//   5. eKYC through the made-up FakeVendor: start with consent → the callback HINT alone verifies nothing → the server's own fetch
//      verifies → only last-4 + the name verdict are stored (the columns are asserted), nothing the vendor over-shared survives;
//   6. a production kind awaiting its contract (karza) → EKYC_NOT_OFFERED (awaiting_contract), nothing written;
//   7. underneath: penny_verified_at without a passing name result is refused by 0255 (BANK_PENNY_WITHOUT_NAME_MATCH).
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { makeTenant, makeUser } from '../../../../test/helpers/fixtures';
import { allowFlags, grantKycConsent } from '../../../../test/helpers/kyc1a';
import {
  startRazorpayXStub, startFakeIdentityVendor, RazorpayXStub, FakeVendorStub, RZPX_KEY_ID, RZPX_KEY_SECRET, RZPX_SOURCE_ACCOUNT,
  RZPX_WEBHOOK_SECRET, FAKE_VENDOR_KEY, FAKE_VENDOR_CALLBACK_SECRET, FAKE_VENDOR_FORBIDDEN, hmacHexOf,
} from '../../../../test/helpers/kyc1b-stubs';
import { AppConfig } from '../../../core/config/app-config';
import { PgPoolProvider } from '../../../core/database/pg-pool.provider';
import { ShardRouter } from '../../../core/sharding/shard-router';
import { PgUnitOfWork } from '../../../core/database/unit-of-work.pg';
import { PgReadReplicaProvider } from '../../../core/database/read-replica.pg';
import { PgOutboxWriter } from '../../../core/outbox/outbox.writer.pg';
import { PgIdempotencyService } from '../../../core/idempotency/idempotency.service.pg';
import { PromMetrics } from '../../../core/observability/metrics.prom';
import { AuditWriter } from '../../../core/audit/audit.writer';
import { FlagsService } from '../../../core/feature-flags/flags.service';
import { InMemoryCacheService } from '../../../core/cache/cache.service.in-memory';
import { ResilienceService } from '../../../core/resilience/resilience.service';
import { RazorpayxEventRegistry } from '../../../core/webhooks/razorpayx-event.registry';
import { LedgerRepository } from '../../../core/wallet/ledger.repository';
import { InProcessWalletClient } from '../../../core/wallet/wallet.client.inprocess';
import { userMain, platform, PlatformAccount } from '../../../core/wallet/account-codes';
import { PayoutRepository } from '../../payments/repositories/payout.repository';
import { PayoutBatchRepository } from '../../payments/repositories/payout-batch.repository';
import { PayoutService } from '../../payments/services/payout.service';
import { PayoutApprovalService } from '../../payments/services/payout-approval.service';
import { OrgWalletReadModel } from '../../payments/read-models/org-wallet.read-model';
import { PaymentsPublisher } from '../../payments/events/payments.publisher';
import { RazorpayPayoutWebhookHandler } from '../../payments/events/handlers/razorpay-webhook.handler';
import { SandboxPayoutGateway } from '../../payments/gateway/sandbox-payout.gateway';
import { PayoutWebhookSignatureError } from '../../payments/domain/payments.errors';
import { RazorpayXFundAccountValidator } from '../gateway/razorpayx-fund-account-validation.adapter';
import { FakeVendorAdapter } from '../gateway/fake-vendor.adapter';
import { bindEkycProvider } from '../gateway/ekyc-provider.provider';
import { BankValidationRepository } from '../repositories/bank-validation.repository';
import { BankValidationService } from '../services/bank-validation.service';
import { BankAccountService } from '../services/bank-account.service';
import { BankAccountRepository } from '../repositories/bank-account.repository';
import { UserRepository } from '../repositories/user.repository';
import { UserTenantRoleRepository } from '../repositories/user-tenant-role.repository';
import { KycDocumentRepository } from '../repositories/kyc-document.repository';
import { EkycSessionRepository } from '../repositories/ekyc-session.repository';
import { ConsentRepository } from '../repositories/consent.repository';
import { KycSpendService } from '../services/kyc-spend.service';
import { EkycService } from '../services/ekyc.service';
import { favWebhookDelegate, FAV_WEBHOOK_EVENTS } from '../events/handlers/fund-account-validation.webhook';
import { BankValidationReviewRefusedError, EkycNotOfferedError } from '../domain/identity.errors';
import type { EkycProvider } from '../gateway/ekyc-provider.port';

const APP_URL = process.env.DATABASE_URL;
const ADMIN_URL = process.env.DATABASE_ADMIN_URL;
const run = APP_URL ? describe : describe.skip;
const AMOUNT = 50000n;
const DESK_NOTE = 'Passbook seen at the counter; the bank prints the initial only';

run('KYC-1b · vendor doors (integration, real Postgres + RLS, stub vendors on 127.0.0.1)', () => {
  let pools: PgPoolProvider; let admin: Pool; let uow: PgUnitOfWork; let replica: PgReadReplicaProvider;
  let rzpx: RazorpayXStub; let fv: FakeVendorStub;
  let bankChecks: BankValidationService; let bankChecksOff: BankValidationService; let banks: BankAccountService; let webhook: RazorpayPayoutWebhookHandler;
  let approvals: PayoutApprovalService; let payouts: (tenantId: string, userId: string, bankId: string) => Promise<string>;
  let wallet: InProcessWalletClient;
  const tenantOn = randomUUID(); const tenantOff = randomUUID();
  const restores: Array<() => Promise<void>> = [];
  let settingsBefore: Array<{ key: string; default_value: unknown }> = [];

  const config = () => new AppConfig({ NODE_ENV: 'test', DATABASE_URL: APP_URL, JWT_ACCESS_SECRET: 'itest-secret-itest-secret', AUTH_HASH_PEPPER: 'itest-pepper-itest-pepper-32x!!', SHARD_COUNT: '1' });
  const role = (u: string, t: string, code: string) => admin.query(
    `INSERT INTO user_tenant_roles (id, user_id, tenant_id, role_id, kyc_status, is_active)
     SELECT gen_random_uuid(), $1, $2, r.id, 'verified', true FROM roles r WHERE r.code=$3 ON CONFLICT (user_id, tenant_id, role_id) DO NOTHING`, [u, t, code]);
  const person = async (t: string, fullName: string) => {
    const u = await makeUser(admin); await admin.query(`UPDATE users SET full_name=$2 WHERE id=$1`, [u, fullName]);
    await role(u, t, 'farmer'); await role(u, t, 'worker');
    return u;
  };
  let faN = 0;
  const tokeniser = { providerCode: 'sandbox', async tokeniseBank() { faN += 1; return { vaultRef: `fa_SynPayee${String(faN).padStart(6, '0')}`, last4: '2222' }; } };
  const bankRow = async (id: string) => (await admin.query(`SELECT penny_verified_at IS NOT NULL AS penny, penny_name_result, penny_validation_id FROM bank_accounts WHERE id=$1`, [id])).rows[0];
  const checkRow = async (bankId: string) => (await admin.query(`SELECT * FROM bank_account_validations WHERE bank_account_id=$1 ORDER BY created_at DESC LIMIT 1`, [bankId])).rows[0];
  const asApp = async (tenantId: string, sql: string, params: unknown[]): Promise<string | null> => {
    const c = await pools.writer(0).connect();
    try {
      await c.query('BEGIN'); await c.query(`SELECT set_config('app.tenant_id', $1, true)`, [tenantId]);
      await c.query(sql, params); return null;
    } catch (e) { return String((e as { code?: string }).code); } finally { await c.query('ROLLBACK').catch(() => undefined); c.release(); }
  };

  beforeAll(async () => {
    admin = new Pool({ connectionString: ADMIN_URL ?? APP_URL });
    await makeTenant(admin, tenantOn, 'K1B'); await makeTenant(admin, tenantOff, 'K1BOFF');
    // the ₹1 is a PAID platform check (D-14): this suite enters a synthetic price and cap, then puts the registry defaults back (NULL)
    settingsBefore = (await admin.query(`SELECT key, default_value FROM setting_definitions WHERE key IN ('kyc.price_paise.bank_validation','kyc.daily_cap_paise')`)).rows;
    await admin.query(`UPDATE setting_definitions SET default_value='100'::jsonb WHERE key='kyc.price_paise.bank_validation'`);
    await admin.query(`UPDATE setting_definitions SET default_value='100000'::jsonb WHERE key='kyc.daily_cap_paise'`);
    restores.push(await allowFlags(admin, [tenantOn], ['kyc_bank_validation', 'kyc_ekyc']));

    rzpx = await startRazorpayXStub(); fv = await startFakeIdentityVendor();
    pools = new PgPoolProvider(config());
    const shards = new ShardRouter(config());
    uow = new PgUnitOfWork(pools, shards); replica = new PgReadReplicaProvider(pools, shards);
    const outbox = new PgOutboxWriter(); const audit = new AuditWriter(pools); const metrics = new PromMetrics();
    const flags = new FlagsService(pools, new InMemoryCacheService());
    const validator = new RazorpayXFundAccountValidator({ keyId: RZPX_KEY_ID, keySecret: RZPX_KEY_SECRET, sourceAccountNumber: RZPX_SOURCE_ACCOUNT, baseUrl: rzpx.url }, new ResilienceService(metrics));
    const mkChecks = (f: FlagsService) => new BankValidationService(uow, outbox, validator, new KycSpendService(uow), audit, new BankValidationRepository(), new UserRepository(replica as any), f);
    bankChecks = mkChecks(flags);
    bankChecksOff = mkChecks({ isEnabled: async () => false } as any);
    const utr = new UserTenantRoleRepository(replica as any);
    banks = new BankAccountService(uow, tokeniser, audit, new BankAccountRepository(replica as any), utr, bankChecks);

    const reg = new RazorpayxEventRegistry();
    for (const e of FAV_WEBHOOK_EVENTS) reg.register(e, favWebhookDelegate(bankChecks));
    const idem = new PgIdempotencyService(pools);
    wallet = new InProcessWalletClient(new LedgerRepository());
    const payoutRepo = new PayoutRepository(replica as any);
    const publisher = new PaymentsPublisher(outbox);
    webhook = new RazorpayPayoutWebhookHandler(uow, idem, metrics, wallet, audit, payoutRepo, publisher,
      new AppConfig({ NODE_ENV: 'test', DATABASE_URL: APP_URL, JWT_ACCESS_SECRET: 'test-access-secret-min-16-chars', RAZORPAYX_WEBHOOK_SECRET: RZPX_WEBHOOK_SECRET }), reg);
    approvals = new PayoutApprovalService(uow, new PayoutBatchRepository(pools), new OrgWalletReadModel(pools));
    const payoutSvc = new PayoutService(uow, outbox, idem, metrics, wallet, new SandboxPayoutGateway('success'), audit, payoutRepo);
    payouts = async (tenantId, userId, bankId) => {
      await uow.run(tenantId, async (tx) => {
        await wallet.post(tx, { tenantId, txnType: 'order_payment', idempotencyKey: `fund:${randomUUID()}`,
          legs: [{ account: userMain(userId), amountMinor: AMOUNT }, { account: platform(PlatformAccount.Gateway), amountMinor: -AMOUNT }] });
        await wallet.post(tx, { tenantId, txnType: 'order_payment', idempotencyKey: `fund-org:${randomUUID()}`,
          legs: [{ account: { kind: 'tenant', tenantId, accountCode: 'main', currencyCode: 'INR' } as any, amountMinor: AMOUNT }, { account: platform(PlatformAccount.Gateway), amountMinor: -AMOUNT }] });
      }, { userId: 'system' });
      const p = await payoutSvc.requestPayout(tenantId, userId, `idem-${randomUUID()}`, { amountMinor: AMOUNT.toString(), bankAccountId: bankId, purpose: 'settlement', currencyCode: 'INR' } as any);
      return p.payoutId;
    };
  }, 60000);

  afterAll(async () => {
    for (const r of restores.reverse()) await r().catch(() => undefined);
    for (const s of settingsBefore) await admin?.query(`UPDATE setting_definitions SET default_value=$2::jsonb WHERE key=$1`, [s.key, JSON.stringify(s.default_value)]);
    await admin?.query(`UPDATE payouts SET status='cancelled' WHERE tenant_id = ANY($1::uuid[]) AND status='queued'`, [[tenantOn, tenantOff]]).catch(() => undefined);
    await rzpx?.close(); await fv?.close();
    await pools?.onModuleDestroy(); await admin?.end();
  });

  it('1 · add bank → FAV created (documented request) → SIGNED webhook completed → penny_verified_at + match → batch pre-flight passes', async () => {
    const u = await person(tenantOn, 'Asha Synthetic Devi');
    const before = rzpx.requests.length;
    const added = await banks.addFullBankAccount(tenantOn, u, { accountNumber: '000011112222', ifsc: 'TEST0000001', holderName: 'Asha Synthetic Devi', isPrimary: true } as any);
    expect(added.verification).toMatchObject({ status: 'created', gate: { verified: false, code: 'BANK_NOT_VERIFIED', reason: 'in_progress' } });
    const sent = rzpx.requests.slice(before);
    expect(sent.map((r) => [r.method, r.path])).toEqual([['POST', '/v1/fund_accounts/validations']]);
    expect(sent[0].body).toMatchObject({ account_number: RZPX_SOURCE_ACCOUNT, fund_account: { id: `fa_SynPayee${String(faN).padStart(6, '0')}` }, amount: 100, currency: 'INR' });
    const row0 = await checkRow(added.id);
    expect(row0).toMatchObject({ tenant_id: tenantOn, status: 'created', provider_code: 'razorpayx', amount_paise: '100', cost_paise: '100', user_id: u, requested_by: u });

    // a payout to that account, prepared into a batch: the pre-flight does NOT count the payee yet (unverified destination)
    // PC-56 FOLLOW-1a (0257, D-1): the WITHDRAWAL itself is now refused by name while the check is in progress — nothing reserved…
    await expect(payouts(tenantOn, u, added.id)).rejects.toMatchObject({ code: 'BANK_ACCOUNT_NOT_VERIFIED', details: { reason: 'not_verified' } });
    expect((await admin.query(`SELECT count(*)::int n FROM payouts WHERE bank_account_id=$1`, [added.id])).rows[0].n).toBe(0);
    // …so the batch pre-flight's refusal is exercised on the only shape that can still reach it: a payout queued BEFORE 0257
    // (legacy data — 0257's NOTICE counts such rows and rewrites none). Inserted as it would have been then.
    await admin.query(
      `INSERT INTO payouts (tenant_id, user_id, bank_account_id, purpose_id, amount_minor, currency_code, status, provider_code, idempotency_key)
       SELECT $1, $2, $3, lv.id, $4, 'INR', 'queued', 'razorpayx', $5 FROM lookup_values lv
        WHERE lv.type_code='payout_purpose' AND lv.tenant_id IS NULL AND lv.code='settlement'`,
      [tenantOn, u, added.id, AMOUNT.toString(), `payout:legacy-${randomUUID()}`]);
    const maker = await makeUser(admin);
    const prep = await approvals.prepare(tenantOn, maker, { batchType: 'settlement_run', executeAt: new Date(Date.now() + 6 * 3600_000) });
    const batch = { id: prep.batchId, itemsTotalMinor: BigInt(prep.itemsTotalMinor) } as any;
    const pf0 = await approvals.runPreflight(tenantOn, batch);
    expect(pf0.lines.find((l: any) => l.check === 'payee_kyc')).toMatchObject({ state: 'fail', detail: '0/1' });

    // the vendor completes; the signed webhook arrives on the EXISTING RazorpayX path and is handed to identity
    rzpx.complete(row0.provider_ref, { accountStatus: 'active', registeredName: 'DEVI ASHA SYNTHETIC', score: 40 });
    const w = rzpx.webhook(row0.provider_ref);
    expect(await webhook.ingest(w.raw, w.signature)).toMatchObject({ ok: true, validation: 'applied', status: 'verified' });
    expect(await bankRow(added.id)).toEqual({ penny: true, penny_name_result: 'match', penny_validation_id: row0.id });
    expect(await checkRow(added.id)).toMatchObject({ status: 'verified', account_status: 'active', name_match: true, name_match_score: 40, name_rule: 'exact_token_set', utr: 'SYNUTR000000001' });
    const pf1 = await approvals.runPreflight(tenantOn, batch);
    expect(pf1.lines.find((l: any) => l.check === 'payee_kyc')).toMatchObject({ state: 'pass', detail: '1/1' });
    expect(pf1.passed).toBe(true);
    // the registered name is stored NOWHERE (validations, accounts, audit, outbox)
    for (const q of [`SELECT count(*)::int n FROM bank_account_validations WHERE row_to_json(bank_account_validations)::text ILIKE '%DEVI ASHA%'`,
      `SELECT count(*)::int n FROM audit_log WHERE coalesce(new_value::text,'') ILIKE '%DEVI ASHA%'`,
      `SELECT count(*)::int n FROM outbox_events WHERE payload::text ILIKE '%DEVI ASHA%'`]) expect((await admin.query(q)).rows[0].n).toBe(0);
    // a replayed webhook changes nothing; and a second request the same day makes NO second vendor call
    expect(await webhook.ingest(w.raw, w.signature)).toMatchObject({ ok: true, validation: 'unchanged' });
    const n = rzpx.requests.length;
    expect(await banks.requestCheck(tenantOn, u, added.id)).toMatchObject({ status: 'verified', gate: { verified: true, code: 'BANK_VERIFIED' } });
    expect(rzpx.requests.length).toBe(n);
  });

  it('2 · a webhook with a wrong signature is refused and changes nothing', async () => {
    const u = await person(tenantOn, 'Ravi Synthetic Patel');
    const added = await banks.addFullBankAccount(tenantOn, u, { accountNumber: '000033334444', ifsc: 'TEST0000001', holderName: 'Ravi Synthetic Patel', isPrimary: true } as any);
    const r = await checkRow(added.id);
    rzpx.complete(r.provider_ref, { accountStatus: 'active', registeredName: 'RAVI SYNTHETIC PATEL' });
    const w = rzpx.webhook(r.provider_ref);
    await expect(webhook.ingest(w.raw, hmacHexOf('not-the-webhook-secret', w.raw))).rejects.toBeInstanceOf(PayoutWebhookSignatureError);
    await expect(webhook.ingest(w.raw, '')).rejects.toBeInstanceOf(PayoutWebhookSignatureError);
    expect((await checkRow(added.id)).status).toBe('created');
    expect(await bankRow(added.id)).toEqual({ penny: false, penny_name_result: null, penny_validation_id: null });
  });

  it('3 · a name mismatch is NOT verified; the manual decision needs a DIFFERENT person (service + 0255 trigger)', async () => {
    const u = await person(tenantOn, 'Meena Synthetic Shah');
    const added = await banks.addFullBankAccount(tenantOn, u, { accountNumber: '000055556666', ifsc: 'TEST0000001', holderName: 'Meena Synthetic Shah', isPrimary: true } as any);
    const r = await checkRow(added.id);
    rzpx.complete(r.provider_ref, { accountStatus: 'active', registeredName: 'M S SHAH', score: 100 });   // a perfect score decides nothing
    const w = rzpx.webhook(r.provider_ref);
    expect(await webhook.ingest(w.raw, w.signature)).toMatchObject({ status: 'name_mismatch' });
    expect(await bankRow(added.id)).toEqual({ penny: false, penny_name_result: 'mismatch', penny_validation_id: r.id });
    expect(await bankChecks.view(tenantOn, added.id, u)).toMatchObject({ status: 'name_mismatch', gate: { verified: false, code: 'BANK_NOT_VERIFIED', reason: 'name_mismatch' } });

    // the owner (who also asked for the check) may not decide it
    const e = await bankChecks.review(tenantOn, { userId: u, canReview: true }, r.id, 'approve', DESK_NOTE).catch((x) => x);
    expect(e).toBeInstanceOf(BankValidationReviewRefusedError);
    expect(e.details).toEqual({ refusals: ['OWN_ACCOUNT', 'MAKER_IS_CHECKER'] });
    // …and underneath, 0255 refuses the same write whatever the service does
    expect(await asApp(tenantOn, `UPDATE bank_account_validations SET status='manual_approved', reviewed_by=$2, reviewed_at=now() WHERE id=$1`, [r.id, u])).toBe('23514');
    // a second person decides
    const desk = await makeUser(admin);
    const v = await bankChecks.review(tenantOn, { userId: desk, canReview: true }, r.id, 'approve', DESK_NOTE);
    expect(v).toMatchObject({ status: 'manual_approved', gate: { verified: true, code: 'BANK_VERIFIED' } });
    expect(await bankRow(added.id)).toEqual({ penny: true, penny_name_result: 'manual_approved', penny_validation_id: r.id });
    expect(await checkRow(added.id)).toMatchObject({ reviewed_by: desk, review_note: DESK_NOTE });
  });

  it('4 · switch OFF → no FAV call at all; the gate says BANK_NOT_VERIFIED · switched_off; the account is saved unverified', async () => {
    const u = await person(tenantOff, 'Off Synthetic Person');
    const banksOff = new BankAccountService(uow, tokeniser, new AuditWriter(pools), new BankAccountRepository(replica as any), new UserTenantRoleRepository(replica as any), bankChecks);
    const before = rzpx.requests.length;
    const added = await banksOff.addFullBankAccount(tenantOff, u, { accountNumber: '000077778888', ifsc: 'TEST0000001', holderName: 'Off Synthetic Person', isPrimary: true } as any);
    expect(added.verification).toEqual({ validationId: null, status: 'not_started', gate: { verified: false, code: 'BANK_NOT_VERIFIED', reason: 'switched_off' } });
    expect(await bankChecksOff.request(tenantOn, u, added.id)).toMatchObject({ gate: { code: 'BANK_NOT_VERIFIED', reason: 'switched_off' } });
    expect(rzpx.requests.length).toBe(before);
    expect([(await admin.query(`SELECT count(*)::int n FROM bank_account_validations WHERE bank_account_id=$1`, [added.id])).rows[0].n, await bankRow(added.id)])
      .toEqual([0, { penny: false, penny_name_result: null, penny_validation_id: null }]);
    // as seeded the switch is OFF for everyone else
    expect((await admin.query(`SELECT is_enabled, rollout_pct FROM feature_flags WHERE key='kyc_bank_validation'`)).rows[0]).toEqual({ is_enabled: true, rollout_pct: 0 });
  });

  it('5 · eKYC via FakeVendor: consent → start → the callback HINT alone verifies nothing → the server fetch verifies; only last-4 + name verdict stored', async () => {
    const u = await person(tenantOn, 'Kavya Synthetic Rao');
    const consentId = await grantKycConsent(admin, u);
    const adapter = new FakeVendorAdapter({ baseUrl: fv.url, apiKey: FAKE_VENDOR_KEY, callbackSecret: FAKE_VENDOR_CALLBACK_SECRET, timeoutMs: 2000 }, new ResilienceService(new PromMetrics()));
    const ekyc = ekycWith(adapter);
    const started = await ekyc.start(tenantOn, u, { docType: 'aadhaar' });
    expect(started).toMatchObject({ status: 'redirected', redirectUrl: expect.stringMatching(/^https:\/\/fake-vendor\.invalid\//) });
    const ref = String((await admin.query(`SELECT provider_ref FROM ekyc_sessions WHERE id=$1`, [started.id])).rows[0].provider_ref);
    expect(fv.sessions.get(ref)).toMatchObject({ reference: started.id, name: 'Kavya Synthetic Rao' });

    // the vendor still says pending: a SIGNED callback (even one claiming "verified") verifies nothing
    fv.setOutcome(ref, { status: 'pending' });
    const raw = JSON.stringify({ session_ref: ref, status: 'verified', id_last4: '0000' });
    expect(await ekyc.callback('fake', raw, { 'x-fake-signature': fv.sign(raw) })).toEqual({ ok: true, status: 'callback_received' });
    expect((await admin.query(`SELECT aadhaar_vault_ref, aadhaar_last4 FROM users WHERE id=$1`, [u])).rows[0]).toEqual({ aadhaar_vault_ref: null, aadhaar_last4: null });
    expect((await admin.query(`SELECT status, last4 FROM ekyc_sessions WHERE id=$1`, [started.id])).rows[0]).toEqual({ status: 'callback_received', last4: null });

    // the server's own fetch is the verdict
    fv.setOutcome(ref, { status: 'verified' });
    expect(await ekyc.complete(tenantOn, u, started.id)).toMatchObject({ status: 'verified', nameMatch: true, maskedId: 'XXXXXXXX7788' });
    const s = (await admin.query(`SELECT * FROM ekyc_sessions WHERE id=$1`, [started.id])).rows[0];
    expect(s).toMatchObject({ status: 'verified', flow: 'digilocker', provider_code: 'fake', consent_id: consentId, last4: '7788', masked_id: 'XXXXXXXX7788', name_match: true });
    // THE COLUMNS: the session table has no place for a name, a photo, an address or a number beyond its last four
    const cols = (await admin.query(`SELECT column_name FROM information_schema.columns WHERE table_name='ekyc_sessions' AND table_schema='public' ORDER BY column_name`)).rows.map((r) => r.column_name);
    expect(cols.filter((c) => /name|photo|address|dob|birth|xml|number|aadhaar|pan|gstin/.test(c))).toEqual(['name_match']);
    expect((await admin.query(`SELECT aadhaar_vault_ref, aadhaar_last4 FROM users WHERE id=$1`, [u])).rows[0]).toEqual({ aadhaar_vault_ref: `fake:${ref}`, aadhaar_last4: '7788' });
    // what the vendor over-shared, and the name on record, are nowhere
    for (const needle of [...Object.values(FAKE_VENDOR_FORBIDDEN), 'Kavya']) {
      for (const q of [`SELECT count(*)::int n FROM ekyc_sessions WHERE row_to_json(ekyc_sessions)::text ILIKE '%' || $1 || '%'`,
        `SELECT count(*)::int n FROM kyc_documents WHERE row_to_json(kyc_documents)::text ILIKE '%' || $1 || '%'`,
        `SELECT count(*)::int n FROM audit_log WHERE coalesce(new_value::text,'') ILIKE '%' || $1 || '%'`,
        `SELECT count(*)::int n FROM outbox_events WHERE payload::text ILIKE '%' || $1 || '%'`]) expect([needle, (await admin.query(q, [needle])).rows[0].n]).toEqual([needle, 0]);
    }
  });

  it('6 · a production kind awaiting its contract (karza) → EKYC_NOT_OFFERED (awaiting_contract); nothing counted, nothing written', async () => {
    const u = await person(tenantOn, 'Karza Synthetic Tester'); await grantKycConsent(admin, u);
    const karza = bindEkycProvider({ ekyc: { kind: 'karza', baseUrl: 'https://ekyc.example.test', apiKey: 'test-ekyc-apikey-unset' }, isProd: true } as any);
    const e = await ekycWith(karza).start(tenantOn, u, { docType: 'aadhaar' }).catch((x) => x);
    expect(e).toBeInstanceOf(EkycNotOfferedError);
    expect([e.code, e.httpStatus, e.details]).toEqual(['EKYC_NOT_OFFERED', 503, { reason: 'awaiting_contract' }]);
    expect((await admin.query(`SELECT count(*)::int n FROM ekyc_sessions WHERE user_id=$1`, [u])).rows[0].n).toBe(0);
    expect((await admin.query(`SELECT count(*)::int n FROM kyc_ekyc_daily_starts WHERE user_id=$1`, [u])).rows[0].n).toBe(0);
  });

  it('7 · underneath: penny_verified_at without a passing name result is refused (0255), and the gate function agrees', async () => {
    const u = await person(tenantOn, 'Gate Synthetic Person');
    const id = (await admin.query(`INSERT INTO bank_accounts (user_id, account_kind, account_last4, ifsc, holder_name, vault_ref) VALUES ($1,'bank','9999','TEST0000001','G','fa_SynGate000001') RETURNING id`, [u])).rows[0].id;
    const code = async (sql: string) => admin.query(sql, [id]).then(() => null, (e) => String(e.code));
    expect(await code(`UPDATE bank_accounts SET penny_verified_at=now() WHERE id=$1`)).toBe('23514');
    expect(await code(`UPDATE bank_accounts SET penny_verified_at=now(), penny_name_result='mismatch' WHERE id=$1`)).toBe('23514');
    // lead QA: a bare 'match' with no ₹1 check behind it is refused too (BANK_RESULT_WITHOUT_CHECK) — the second-person rule cannot be stepped around
    expect(await code(`UPDATE bank_accounts SET penny_verified_at=now(), penny_name_result='match' WHERE id=$1`)).toBe('23514');
    expect(await code(`UPDATE bank_accounts SET penny_verified_at=now(), penny_name_result='manual_approved' WHERE id=$1`)).toBe('23514');
    expect(await code(`UPDATE bank_accounts SET penny_verified_at=NULL, penny_name_result=NULL WHERE id=$1`)).toBeNull();   // undoing is never blocked
    const f = (await admin.query(`SELECT kv_bank_account_verified(now(), 'match') a, kv_bank_account_verified(now(), 'manual_approved') b,
      kv_bank_account_verified(now(), 'mismatch') c, kv_bank_account_verified(NULL, 'match') d, kv_bank_account_verified(now(), NULL) e`)).rows[0];
    expect(f).toEqual({ a: true, b: true, c: false, d: false, e: false });
  });

  // eKYC service wired like the module (real repositories, real spend gate, real flags), around a given provider
  function ekycWith(provider: EkycProvider): EkycService {
    return new EkycService(uow, new PgOutboxWriter(), provider, new AuditWriter(pools), new EkycSessionRepository(replica as any), new UserRepository(replica as any),
      new KycDocumentRepository(replica as any), new UserTenantRoleRepository(replica as any), new FlagsService(pools, new InMemoryCacheService()),
      new ConsentRepository(replica as any), new KycSpendService(uow));
  }
});
