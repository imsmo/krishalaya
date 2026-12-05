// PC-56 KYC-1c · ERASED IS GONE (real Postgres + a stub S3 and a stub RazorpayX on 127.0.0.1; gated on DATABASE_URL + DATABASE_ADMIN_URL).
//
//   a person with KYC scans, a photo and two RazorpayX fund accounts, and a bystander whose files must survive
//     → the worker's cooling job (kv_relay) → identity.erasure_ready through the REAL OutboxDispatcher (kv_relay) → 0245/0256's wall
//     → D-17: the worker's media-storage-purge job (kv_relay, the REAL job + the REAL packages/storage delete path against the stub S3):
//          flag OFF → nothing deleted, said by name; flag ON → EXACTLY the person's objects (every version) deleted, one evidence row per
//          object (the key's hash, never the key), the bystander's objects untouched, a second run a no-op; evidence cannot be rewritten;
//     → D-18: the api's payout-provider-forget job (kv_relay pool, the REAL RazorpayX adapter against the stub): each fund account PATCHed
//          {"active": false} (an unknown id reads already_gone), the provider id cleared, and the erasure's evidence closed — fund accounts
//          `deactivated`, the CONTACT `refused` by name (contact_deactivation_undocumented); no contacts endpoint is ever called.
//   D-8: a verified business buyer's FULL GSTIN (checksum-valid, stored on submit) is on the tax invoice; the database refuses a GSTIN whose
//        check digit is wrong.
import { randomUUID, createHash } from 'node:crypto';
import { Pool } from 'pg';
import { makeTenant, makeUser, makeCategory } from '../../../../test/helpers/fixtures';
import { startS3Stub, startRazorpayXFundAccountsStub, S3Stub, RazorpayXFundAccountsStub } from '../../../../test/helpers/kyc1c-stubs';
import { OutboxDispatcher, OutboxHandlerRegistry } from '../../../core/outbox/outbox.dispatcher';
import { uuidv7 } from '../../../core/database/uuid.util';
import { ResilienceService } from '../../../core/resilience/resilience.service';
import { AppConfig } from '../../../core/config/app-config';
import { PgPoolProvider } from '../../../core/database/pg-pool.provider';
import { ShardRouter } from '../../../core/sharding/shard-router';
import { PgUnitOfWork } from '../../../core/database/unit-of-work.pg';
import { PgReadReplicaProvider } from '../../../core/database/read-replica.pg';
import { PromMetrics } from '../../../core/observability/metrics.prom';
import { AuditWriter } from '../../../core/audit/audit.writer';
import { ErasureReadyHandler } from '../events/handlers/erasure-ready.handler';
import { RazorpayXFundAccountDeactivator } from '../gateway/razorpayx-fund-account-deactivation.adapter';
import { PayoutProviderForgetJob } from '../jobs/payout-provider-forget.job';
import { BusinessKycService } from '../services/business-kyc.service';
import { BusinessKycRepository } from '../repositories/business-kyc.repository';
import { TradeInvoiceRepository } from '../../payments/repositories/trade-invoice.repository';
import { TaxRuleRepository } from '../../payments/repositories/tax-rule.repository';
import { TradeInvoiceService } from '../../payments/services/trade-invoice.service';
import { gstr1Verdict } from '../../payments/domain/gstr1';
// the worker's jobs themselves, not copies of their SQL
import { dpdpErasureCoolingJob } from '../../../../../worker/src/jobs/dpdp-erasure-cooling.job';
import { runMediaStoragePurge } from '../../../../../worker/src/jobs/media-storage-purge.job';
import { makeMediaPurger } from '../../../../../worker/src/storage/media-purger';

const APP_URL = process.env.DATABASE_URL;
const ADMIN_URL = process.env.DATABASE_ADMIN_URL;
const run = APP_URL && ADMIN_URL ? describe : describe.skip;
jest.setTimeout(120_000);

const metrics = { inc: () => undefined, observe: () => undefined, setGauge: () => undefined, gauge: () => undefined } as any;
const sha = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex');
const FA_LIVE = 'fa_SynKycOneC0001';      // known to the stub → deactivated
const FA_GONE = 'fa_SynKycOneCGone1';     // unknown to the stub → "is not a valid id" → already_gone
const SELLER_GSTIN = '24ZZSYN1234Q1ZL';   // synthetic, valid check digit
const BUYER_GSTIN = '27ZZSYN5678R1ZP';    // synthetic, valid check digit
const BUYER_PAN = 'ZZSYN5678R';

run('PC-56 KYC-1c · erased is gone — storage purge, payout provider forgets, full GSTIN on the invoice (integration)', () => {
  let admin: Pool; let app: Pool; let relay: Pool;
  let s3: S3Stub; let rzp: RazorpayXFundAccountsStub;
  let T: string; let P: string; let Q: string; let dsr: string;
  const pKeys: string[] = []; const qKeys: string[] = [];
  let pMedia: string[] = [];

  const q = async (sql: string, p: unknown[] = []) => (await admin.query(sql, p)).rows;
  const one = async (sql: string, p: unknown[] = []) => (await admin.query(sql, p)).rows[0];

  beforeAll(async () => {
    admin = new Pool({ connectionString: ADMIN_URL });
    app = new Pool({ connectionString: APP_URL });
    let relayUrl = process.env.RELAY_TEST_DATABASE_URL;
    if (!relayUrl) {
      await admin.query(`ALTER ROLE kv_relay WITH LOGIN PASSWORD 'dev'`);   // as db/local/local-login-roles.sql
      const u = new URL(APP_URL as string); u.username = 'kv_relay'; u.password = 'dev'; relayUrl = u.toString();
    }
    relay = new Pool({ connectionString: relayUrl });
    expect((await relay.query(`SELECT current_user AS u`)).rows[0].u).toBe('kv_relay');
    s3 = await startS3Stub();
    rzp = await startRazorpayXFundAccountsStub();
    rzp.known.add(FA_LIVE);
    T = await makeTenant(admin, randomUUID(), 'KYC-1c Coop');
  });
  afterAll(async () => {
    await admin?.query(`UPDATE feature_flags SET is_enabled = false WHERE key = 'media_storage_purge'`).catch(() => undefined);
    await Promise.all([admin?.end(), app?.end(), relay?.end(), s3?.close(), rzp?.close()]);
  });

  async function person(name: string): Promise<string> {
    const id = uuidv7();
    await admin.query(`INSERT INTO users (id, phone, full_name) VALUES ($1,$2,$3)`, [id, '+9195' + String(Math.floor(10000000 + Math.random() * 89999999)), name]);
    await admin.query(`INSERT INTO user_tenant_roles (user_id, tenant_id, role_id, is_active, approved_at)
      SELECT $1, $2, r.id, true, now() FROM roles r WHERE r.code='farmer'`, [id, T]);
    return id;
  }
  async function media(owner: string, kind: string, keys: string[], versions: number): Promise<string> {
    const id = randomUUID(); const key = `t/${T}/${kind}/${id}.jpg`;
    await admin.query(`INSERT INTO media_assets (id, tenant_id, uploader_user_id, kind, s3_key, mime_type, bytes, sha256, scan_status)
      VALUES ($1,$2,$3,$4,$5,'image/jpeg',1000,$6,'clean')`, [id, T, owner, kind, key, sha(id)]);
    s3.put(key, versions); keys.push(key);
    return id;
  }
  const relayPurge = async (on: boolean) => {
    const c = await relay.connect();
    try {
      return await runMediaStoragePurge({ client: c, metrics, mediaPurger: on ? makeMediaPurger({ bucket: s3.bucket, region: 'ap-south-1', endpoint: s3.url,
        forcePathStyle: true, staticCredentials: { accessKeyId: 'AKIDITESTSYNTHETIC', secretAccessKey: 'itest-synthetic-secret' } }) : undefined });
    } finally { c.release(); }
  };
  const deletes = () => s3.calls.filter((c) => c.method === 'DELETE');

  it('erasing a person QUEUES their files and their RazorpayX fund accounts (nothing deleted yet)', async () => {
    P = await person('Synthetic Erased Person');
    Q = await person('Synthetic Bystander');
    // P: a profile photo (2 stored versions) and a KYC scan (3 versions) with its document; Q: a photo that must survive
    const photo = await media(P, 'image', pKeys, 2);
    await admin.query(`UPDATE users SET photo_media_id=$2 WHERE id=$1`, [P, photo]);
    const scan = await media(P, 'document', pKeys, 3);
    const c = await admin.connect();
    try {
      await c.query('BEGIN'); await c.query('SET LOCAL session_replication_role = replica');
      await c.query(`INSERT INTO kyc_documents (tenant_id, user_id, doc_type_id, media_id, doc_no_masked, status, subject_kind, doc_type_code, submitted_by, last_decision)
        SELECT $1, $2, lv.id, $3, 'XXXX-1234', 'pending', 'user', 'pan', $2, 'submit'
          FROM lookup_values lv WHERE lv.type_code='doc_type' AND lv.code='pan' AND lv.tenant_id IS NULL LIMIT 1`, [T, P, scan]);
      await c.query('COMMIT');
    } catch (e) { await c.query('ROLLBACK'); throw e; } finally { c.release(); }
    pMedia = [photo, scan];
    await media(Q, 'image', qKeys, 2);
    // a neighbour key that shares P's prefix: the purge lists by prefix and must delete only the EXACT key
    const neighbour = `${pKeys[0]}.bak`; s3.put(neighbour, 1); qKeys.push(neighbour);
    // P's two bank accounts, both RazorpayX fund accounts
    for (const [ref, last4] of [[FA_LIVE, '1111'], [FA_GONE, '2222']]) {
      await admin.query(`INSERT INTO bank_accounts (user_id, tenant_id, account_kind, account_last4, ifsc, holder_name, vault_ref, is_primary)
        VALUES ($1,$2,'bank',$3,'SBIN0001234','Synthetic Erased Person',$4,false)`, [P, T, last4, ref]);
    }

    dsr = uuidv7();
    await admin.query(`INSERT INTO data_subject_requests (id, user_id, request_type, status, cooling_ends_at, acknowledged_at)
      VALUES ($1,$2,'erasure','open', now() - interval '1 day', now() - interval '91 days')`, [dsr, P]);
    const rc = await relay.connect();
    try { await dpdpErasureCoolingJob.run({ client: rc, metrics }); } finally { rc.release(); }
    const reg = new OutboxHandlerRegistry(); reg.register(new ErasureReadyHandler());
    const d = new OutboxDispatcher(relay, reg, metrics);
    for (const r of await q(`SELECT id::text FROM outbox_events WHERE status='pending' AND event_type='identity.erasure_ready' AND aggregate_id=$1`, [P])) {
      const out = await d.relayById(r.id); if (out.status === 'failed') throw out.error;
    }
    expect((await one(`SELECT status FROM data_subject_requests WHERE id=$1`, [dsr])).status).toBe('completed');

    const m = await q(`SELECT id, deleted_at, storage_purge_requested_at, storage_purge_reason, storage_purged_at FROM media_assets WHERE id = ANY($1::uuid[])`, [pMedia]);
    expect(m).toHaveLength(2);
    for (const r of m) expect(r).toMatchObject({ storage_purge_reason: 'dsr_erasure', storage_purged_at: null });
    const summary = (await one(`SELECT erasure_summary FROM data_subject_requests WHERE id=$1`, [dsr])).erasure_summary;
    expect(summary.storagePurge).toEqual({ status: 'queued', job: 'media-storage-purge', flag: 'media_storage_purge', evidence: 'media_storage_purge_evidence' });

    // D-18: queued BEFORE the vault reference was destroyed; the id is held only while the call is owed
    const ppe = await q(`SELECT status, fund_account_ref, fund_account_ref_sha256, contact_outcome FROM payout_provider_erasures WHERE request_id=$1 ORDER BY fund_account_ref`, [dsr]);
    expect(ppe).toEqual([
      { status: 'pending', fund_account_ref: FA_LIVE, fund_account_ref_sha256: sha(FA_LIVE), contact_outcome: 'contact_deactivation_undocumented' },
      { status: 'pending', fund_account_ref: FA_GONE, fund_account_ref_sha256: sha(FA_GONE), contact_outcome: 'contact_deactivation_undocumented' },
    ].sort((a, b) => a.fund_account_ref.localeCompare(b.fund_account_ref)));
    expect((await q(`SELECT vault_ref FROM bank_accounts WHERE user_id=$1`, [P])).every((r) => String(r.vault_ref).startsWith('erased:'))).toBe(true);
    expect(deletes()).toHaveLength(0);
  });

  it('flag OFF → nothing deleted, nothing marked, said by name', async () => {
    expect((await one(`SELECT is_enabled FROM feature_flags WHERE key='media_storage_purge'`)).is_enabled).toBe(false);
    const r = await relayPurge(true);
    expect(r).toMatchObject({ status: 'switched_off', reason: 'media_storage_purge_off' });
    expect(deletes()).toHaveLength(0);
    expect(await q(`SELECT 1 FROM media_assets WHERE id = ANY($1::uuid[]) AND storage_purged_at IS NOT NULL`, [pMedia])).toHaveLength(0);
  });

  it('flag ON → EXACTLY the person\'s objects, every version, are deleted; evidence per object; the bystander untouched; second run a no-op', async () => {
    await admin.query(`UPDATE feature_flags SET is_enabled = true, rollout_pct = 100, rules = '{}' WHERE key='media_storage_purge'`);
    const r = await relayPurge(true);
    expect(r).toMatchObject({ status: 'ran', failed: 0, aborted: false });
    expect((r as any).purged).toBeGreaterThanOrEqual(2);   // P's two (and any other queued row in this database)

    const deletedKeys = [...new Set(deletes().map((c) => c.key))];
    for (const k of pKeys) expect(deletedKeys).toContain(k);
    for (const k of qKeys) expect(deletedKeys).not.toContain(k);
    expect(deletes().filter((c) => pKeys.includes(c.key))).toHaveLength(5);   // 2 + 3 versions
    expect(deletes().every((c) => c.signed)).toBe(true);
    for (const k of pKeys) expect(s3.objects.has(k)).toBe(false);
    for (const k of qKeys) expect(s3.objects.has(k)).toBe(true);

    const ev = await q(`SELECT media_asset_id, object_role, key_sha256, purge_reason, outcome, versions_deleted, executed_by FROM media_storage_purge_evidence
                         WHERE media_asset_id = ANY($1::uuid[]) ORDER BY versions_deleted`, [pMedia]);
    expect(ev).toEqual([
      { media_asset_id: pMedia[0], object_role: 'original', key_sha256: sha(pKeys[0]), purge_reason: 'dsr_erasure', outcome: 'deleted', versions_deleted: 2, executed_by: 'worker:media-storage-purge' },
      { media_asset_id: pMedia[1], object_role: 'original', key_sha256: sha(pKeys[1]), purge_reason: 'dsr_erasure', outcome: 'deleted', versions_deleted: 3, executed_by: 'worker:media-storage-purge' },
    ]);
    expect(JSON.stringify(await q(`SELECT * FROM media_storage_purge_evidence WHERE media_asset_id = ANY($1::uuid[])`, [pMedia]))).not.toContain(`t/${T}/`);
    expect(await q(`SELECT 1 FROM media_assets WHERE id = ANY($1::uuid[]) AND storage_purged_at IS NULL`, [pMedia])).toHaveLength(0);

    const before = s3.calls.length;
    const again = await relayPurge(true);
    expect(again).toMatchObject({ status: 'ran', purged: 0, failed: 0 });
    expect(s3.calls.length).toBe(before);
  });

  it('the evidence cannot be rewritten or removed (trigger), and kv_relay may only INSERT it', async () => {
    await expect(admin.query(`UPDATE media_storage_purge_evidence SET outcome='already_absent', versions_deleted=0 WHERE media_asset_id=$1`, [pMedia[0]])).rejects.toBeTruthy();
    await expect(admin.query(`DELETE FROM media_storage_purge_evidence WHERE media_asset_id=$1`, [pMedia[0]])).rejects.toBeTruthy();
    for (const priv of ['UPDATE', 'DELETE', 'TRUNCATE']) {
      expect((await one(`SELECT has_table_privilege('kv_relay','media_storage_purge_evidence',$1) AS v`, [priv])).v).toBe(false);
    }
    expect((await one(`SELECT has_table_privilege('kv_relay','media_storage_purge_evidence','INSERT') AS v`)).v).toBe(true);
    expect((await one(`SELECT has_table_privilege('kv_app','media_storage_purge_evidence','SELECT') AS v`)).v).toBe(false);
  });

  it('D-18: the fund accounts are deactivated (documented PATCH), the provider id cleared, the contact REFUSED by name', async () => {
    const job = new PayoutProviderForgetJob(1, new RazorpayXFundAccountDeactivator({ keyId: 'rzp_test_synthetic', keySecret: 'synthetic', baseUrl: rzp.url, timeoutMs: 3000 },
      new ResilienceService(metrics)), metrics);
    const rep = await job.sweep(relay);
    expect(rep).toMatchObject({ deactivated: 1, alreadyGone: 1, refused: 0, retry: 0 });
    expect(rep.closed).toBeGreaterThanOrEqual(1);

    const patches = rzp.calls.filter((c) => c.method === 'PATCH');
    expect(patches.map((c) => c.path).sort()).toEqual([`/v1/fund_accounts/${FA_GONE}`, `/v1/fund_accounts/${FA_LIVE}`].sort());
    for (const p of patches) {
      expect(p.body).toEqual({ active: false });
      expect(p.auth).toBe('Basic ' + Buffer.from('rzp_test_synthetic:synthetic').toString('base64'));
    }
    expect(rzp.calls.some((c) => c.path.includes('/contacts'))).toBe(false);

    const rows = await q(`SELECT status, fund_account_ref, fund_account_ref_sha256, resolved_at FROM payout_provider_erasures WHERE request_id=$1`, [dsr]);
    expect(rows.map((r) => [r.fund_account_ref_sha256, r.status]).sort()).toEqual([[sha(FA_GONE), 'already_gone'], [sha(FA_LIVE), 'deactivated']].sort());
    expect(rows.every((r) => r.fund_account_ref === null && r.resolved_at !== null)).toBe(true);

    const ev = await q(`SELECT data_class, action, rows_affected, note, executed_by FROM dsr_erasure_actions WHERE request_id=$1 AND data_class LIKE 'razorpayx_%' ORDER BY data_class`, [dsr]);
    expect(ev.map((e) => [e.data_class, e.action])).toEqual([['razorpayx_contacts', 'refused'], ['razorpayx_fund_accounts', 'deactivated']]);
    expect(ev[0].note).toContain('contact_deactivation_undocumented');
    expect(ev.every((e) => e.executed_by === 'worker:payout-provider-forget')).toBe(true);
    expect(JSON.stringify(ev)).not.toMatch(/fa_SynKyc/);

    // a resolved row is final, and a second sweep calls nobody
    await expect(admin.query(`UPDATE payout_provider_erasures SET status='pending', resolved_at=NULL, fund_account_ref=$2 WHERE request_id=$1`, [dsr, FA_LIVE])).rejects.toBeTruthy();
    const n = rzp.calls.length;
    expect((await job.sweep(relay)).tried).toBe(0);
    expect(rzp.calls.length).toBe(n);
  });

  it('D-8: a verified business buyer\'s FULL GSTIN is on the tax invoice (GSTR-1 b2b); a wrong check digit never reaches the table', async () => {
    const config = new AppConfig({ NODE_ENV: 'test', DATABASE_URL: APP_URL, JWT_ACCESS_SECRET: 'itest-secret-itest-secret', AUTH_HASH_PEPPER: 'itest-pepper-itest-pepper-32x!!', SHARD_COUNT: '1' });
    const pools = new PgPoolProvider(config); const shards = new ShardRouter(config);
    try {
      const uow = new PgUnitOfWork(pools, shards); const replica = new PgReadReplicaProvider(pools, shards);
      const prom = new PromMetrics();
      const kyc = new BusinessKycService(uow, new AuditWriter(pools), new BusinessKycRepository(replica as any));
      const invRepo = new TradeInvoiceRepository(replica as any);
      const invoices = new TradeInvoiceService(prom, null as any, new TaxRuleRepository(replica as any), invRepo, null as any);
      const buyer = await makeUser(admin); const seller = await makeUser(admin);
      await admin.query(`UPDATE tenants SET gstin = $2 WHERE id = $1`, [T, SELLER_GSTIN]);

      await kyc.submit(T, buyer, { businessType: 'trader', legalName: 'Synthetic Traders LLP', gstin: BUYER_GSTIN, pan: BUYER_PAN, docMediaIds: [] } as any, null);
      const prof = await one(`SELECT gstin, gstin_masked, status FROM business_kyc_profiles WHERE tenant_id=$1 AND user_id=$2`, [T, buyer]);
      expect(prof).toMatchObject({ gstin: BUYER_GSTIN, status: 'pending' });
      expect(prof.gstin_masked).not.toBe(BUYER_GSTIN);
      expect((await kyc.status(T, buyer)).gstinOnInvoice).toBe(false);                  // pending: not on invoices yet
      const audit = await q(`SELECT new_value FROM audit_log WHERE action='business_kyc.submitted' AND actor_user_id=$1`, [buyer]);
      expect(JSON.stringify(audit)).not.toContain(BUYER_GSTIN);                          // audit keeps the mask only
      await admin.query(`UPDATE business_kyc_profiles SET status='verified', reviewed_at=now() WHERE tenant_id=$1 AND user_id=$2`, [T, buyer]);
      expect((await kyc.status(T, buyer)).gstinOnInvoice).toBe(true);

      const orderId = randomUUID(); const categoryId = await makeCategory(admin);
      await uow.run(T, (tx) => invoices.generateForOrder(tx, { tenantId: T, orderId, buyerUserId: buyer, sellerUserId: seller, totalMinor: 1_000_000n, categoryId, deliveryAddressId: null }), { userId: 'system' });
      const inv = await one(`SELECT buyer_gstin, seller_gstin, supply_type, place_of_supply_code, taxable_minor, tax_minor, invoice_no, total_minor, tax_basis_complete
                               FROM trade_invoices WHERE tenant_id=$1 AND order_id=$2`, [T, orderId]);
      expect(inv.buyer_gstin).toBe(BUYER_GSTIN);
      expect(inv.seller_gstin).toBe(SELLER_GSTIN);
      expect(inv.place_of_supply_code).toBe('27');                                       // from the buyer's GSTIN state
      expect(inv.supply_type).toBe('inter');
      expect(gstr1Verdict({ invoiceNo: inv.invoice_no, buyerGstin: inv.buyer_gstin, supplyType: inv.supply_type, placeOfSupplyCode: inv.place_of_supply_code,
        totalMinor: BigInt(inv.total_minor), taxableMinor: inv.taxable_minor === null ? null : BigInt(inv.taxable_minor), taxMinor: BigInt(inv.tax_minor),
        basisComplete: inv.tax_basis_complete } as any)).toEqual({ kind: 'section', section: 'b2b' });

      // the database re-checks the check digit for any future writer
      await expect(admin.query(`UPDATE business_kyc_profiles SET gstin = '27ZZSYN5678R1ZQ' WHERE tenant_id=$1 AND user_id=$2`, [T, buyer]))
        .rejects.toMatchObject({ code: '23514' });
    } finally { await pools.onModuleDestroy(); }
  });
});
