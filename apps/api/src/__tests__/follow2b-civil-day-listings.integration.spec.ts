// apps/api/src/__tests__/follow2b-civil-day-listings.integration.spec.ts · PC-56 FOLLOW-2b, item 3 — the Indian day for listings, real Postgres.
//
// The buyer-facing listing reads compared rule windows and certificate validity with the SESSION's `CURRENT_DATE`. Nothing sets a session zone,
// so on a default (UTC) server, between 00:00 and 05:30 IST, "today" was still yesterday: a rule effective today (IST) did not lock the cart
// or show in search, and a certificate kept its badge a day too long — while the catalogue side (FOLLOW-1d) already used the Indian day.
//
// THE CLOCK TECHNIQUE (FOLLOW-1e partner3a's "DB clock", adapted). The database clock cannot be pinned, so the SESSION is skewed instead. Every
// read runs TWICE, on two pools whose session `timezone` is a POSIX offset exactly one day from India's:
//   • BEHIND, `<-18:30>+18:30` (= IST − 24 h): the session's date is always the Indian YESTERDAY — exactly the 00:00–05:30 IST condition of a
//     UTC server, at any hour of the day. It catches a read whose `effective_from <= …` / `valid_until >= …` uses the session day;
//   • AHEAD, `<+29:30>-29:30` (= IST + 24 h): the session's date is always the Indian TOMORROW. It catches the other end of a window
//     (`effective_to >= …`). (A first version skewed by one real zone only and let a mutant of one end survive — B14 in the notes.)
// Each run asserts its skew first, so the spec can never pass vacuously. Fixtures are dated from the DATABASE clock in IST.
//
// Proved: a rule effective ONLY today (IST) → the cart lock (licence + banned region), the search lock and the listing marker are all on;
// a certificate valid until today (IST) → badged in search and on the listing page, and NOT expired by the job; one valid until yesterday
// (IST) → no badge, and the job expires it. The badge and the job agree on both, and the job's own boundary is the Indian midnight.
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { makeTenant, makeUser } from '../../test/helpers/fixtures';
import { AppConfig } from '../core/config/app-config';
import { PgPoolProvider } from '../core/database/pg-pool.provider';
import { ShardRouter } from '../core/sharding/shard-router';
import { PgReadReplicaProvider } from '../core/database/read-replica.pg';
import { PromMetrics } from '../core/observability/metrics.prom';
import { TxContext } from '../core/database/unit-of-work';
import { ListingPurchaseReadModel } from '../modules/listings/read-models/listing-purchase.read-model';
import { ListingSearchReadModel } from '../modules/listings/read-models/listing-search.read-model';
import { ListingRegulatedReadModel } from '../modules/listings/read-models/listing-regulated.read-model';
import { ListingPublicFactsReadModel } from '../modules/listings/read-models/listing-public-facts.read-model';
import { QueryListingSchema } from '../modules/listings/dto/query-listing.dto';
import { CertificateRepository } from '../modules/catalogue/repositories/certificate.repository';

const APP_URL = process.env.DATABASE_URL;
const ADMIN_URL = process.env.DATABASE_ADMIN_URL;
const run = APP_URL && ADMIN_URL ? describe : describe.skip;
const MAHARASHTRA = '11111111-0000-7000-8000-000000000002';
const PUNE = '11111111-0000-7000-8000-000000000201';   // a district inside Maharashtra (seed core/0002)

const withSessionZone = (url: string, zone: string) => { const u = new URL(url); u.searchParams.set('options', `-c timezone=${zone}`); return u.toString(); };
const SKEWS = [['behind (the 00:00–05:30 IST condition)', '<-18:30>+18:30', -1], ['ahead', '<+29:30>-29:30', 1]] as const;

describe.each(SKEWS)('session day %s', (_label, ZONE, DAYS) => run(`PC-56 FOLLOW-2b · listings read the Indian day, whatever the session zone (integration, real Postgres) · ${ZONE}`, () => {
  let admin: Pool; let skewed: Pool; let pools: PgPoolProvider;
  let purchase: ListingPurchaseReadModel; let search: ListingSearchReadModel; let regulated: ListingRegulatedReadModel; let facts: ListingPublicFactsReadModel;
  let certs: CertificateRepository;
  const zone = ZONE; let istToday = ''; let istYesterday = ''; let sessionToday = ''; let expectedSessionDay = '';
  const T = randomUUID();
  const L: Record<string, string> = {}; const C: Record<string, string> = {};
  let maharashtra = '';

  beforeAll(async () => {
    admin = new Pool({ connectionString: ADMIN_URL });
    const d = (await admin.query(`SELECT (now() AT TIME ZONE 'Asia/Kolkata')::date::text AS t, ((now() AT TIME ZONE 'Asia/Kolkata')::date - 1)::text AS y,
                                         ((now() AT TIME ZONE 'Asia/Kolkata')::date + $1::int)::text AS s`, [DAYS])).rows[0];
    istToday = d.t; istYesterday = d.y; expectedSessionDay = d.s;

    const url = withSessionZone(APP_URL as string, zone);
    skewed = new Pool({ connectionString: withSessionZone(ADMIN_URL as string, zone), max: 2 });
    const config = new AppConfig({ NODE_ENV: 'test', DATABASE_URL: url, JWT_ACCESS_SECRET: 'itest-secret-itest-secret', AUTH_HASH_PEPPER: 'itest-pepper-itest-pepper-32x!!', SHARD_COUNT: '1' });
    pools = new PgPoolProvider(config);
    const replica = new PgReadReplicaProvider(pools, new ShardRouter(config));
    purchase = new ListingPurchaseReadModel(replica);
    search = new ListingSearchReadModel(replica, new PromMetrics());
    regulated = new ListingRegulatedReadModel(replica);
    facts = new ListingPublicFactsReadModel(replica);
    certs = new CertificateRepository(replica);
    sessionToday = (await replica.forTenant(T).query<{ d: string }>(`SELECT CURRENT_DATE::text AS d`)).rows[0].d;

    await makeTenant(admin, T, `Civil day FPO ${T.slice(0, 4)}`);
    await admin.query(`UPDATE tenants SET approved_at = now() WHERE id = $1`, [T]);
    const seller = await makeUser(admin); const farmer = await makeUser(admin);
    await admin.query(`INSERT INTO user_tenant_roles (user_id, tenant_id, role_id, is_active) SELECT $1, $2, id, true FROM roles WHERE code = 'farmer' ON CONFLICT DO NOTHING`, [seller, T]);
    await admin.query(`INSERT INTO units (code, default_name, unit_class, is_active) VALUES ('quintal', 'Quintal', 'mass', true) ON CONFLICT (code) DO NOTHING`);
    const code = 'c2bd' + randomUUID().replace(/-/g, '').slice(0, 12);
    const cat = (await admin.query(`INSERT INTO categories (code, default_name, path, depth, is_active) VALUES ($1::text, 'Civil day 2b', $1::text::ltree, 1, true) RETURNING id`, [code])).rows[0].id;
    const product = async (name: string) => (await admin.query(`INSERT INTO products (category_id, default_name, default_unit, is_active) VALUES ($1, $2, 'quintal', true) RETURNING id`, [cat, name])).rows[0].id as string;
    const pLic = await product('Licensed input 2b'); const pBan = await product('Banned input 2b'); const pOrg = await product('Organic groundnut 2b');
    // rules in force ONLY today, in India: the window is [IST today, IST today]
    await admin.query(`INSERT INTO regulated_product_rules (product_id, rule_type, payload, effective_from, effective_to) VALUES ($1, 'license_required', '{}'::jsonb, $2::date, $2::date)`, [pLic, istToday]);
    await admin.query(`INSERT INTO regulated_product_rules (product_id, rule_type, region_id, payload, effective_from, effective_to) VALUES ($1, 'banned_state', $2, '{}'::jsonb, $3::date, $3::date)`, [pBan, MAHARASHTRA, istToday]);
    maharashtra = (await admin.query(`SELECT default_name FROM admin_regions WHERE id = $1`, [MAHARASHTRA])).rows[0].default_name;
    const listing = async (title: string, productId: string, organic: string | null) => (await admin.query(
      `INSERT INTO listings (tenant_id, seller_user_id, product_id, category_id, title, quantity_total, quantity_available, min_order_qty, unit_code,
                             price_minor, currency_code, status, visibility, published_at, organic_claim)
       VALUES ($1, $2, $3, $4, $5, 10, 10, 1, 'quintal', 500000, 'INR', 'published', 'public', now(), $6) RETURNING id`, [T, seller, productId, cat, title, organic])).rows[0].id as string;
    L.lic = await listing('Licensed lot 2b', pLic, null);
    L.ban = await listing('Banned lot 2b', pBan, null);
    L.today = await listing('Certified until today 2b', pOrg, 'certified');
    L.yesterday = await listing('Certified until yesterday 2b', pOrg, 'certified');
    const npop = (await admin.query(`SELECT id FROM lookup_values WHERE type_code = 'cert_type' AND tenant_id IS NULL AND code = 'npop'`)).rows[0].id;
    const cert = async (no: string, listingId: string, validUntil: string) => (await admin.query(
      `INSERT INTO certificates (tenant_id, owner_user_id, cert_type_id, cert_no, subject_type, subject_id, status, valid_until) VALUES ($1, $2, $3, $4, 'listing', $5, 'verified', $6::date) RETURNING id`,
      [T, farmer, npop, no, listingId, validUntil])).rows[0].id as string;
    C.today = await cert(`F2B-T-${T.slice(0, 6)}`, L.today, istToday);
    C.yesterday = await cert(`F2B-Y-${T.slice(0, 6)}`, L.yesterday, istYesterday);
  }, 60_000);

  afterAll(async () => {
    await admin?.query(`UPDATE certificates SET deleted_at = now() WHERE tenant_id = $1`, [T]).catch(() => undefined);   // nothing left for another suite's expiry claim
    await pools?.onModuleDestroy(); await skewed?.end(); await admin?.end();
  });

  it('the skew is real: the session\'s CURRENT_DATE is one day off the Indian day', () => {
    expect(sessionToday).not.toBe(istToday);
    expect(sessionToday).toBe(expectedSessionDay);
  });

  it('a rule effective only today (IST) locks the cart: licence required, and the banned state named for an address inside it', async () => {
    const f = await purchase.forListings(T, [L.lic, L.ban], PUNE);
    expect(f.get(L.lic)?.licenceRequired).toBe(true);
    expect(f.get(L.ban)?.bannedRegion).toBe(maharashtra);
  });

  it('the same rule shows in search (the feed lock) and on the listing page (the marker)', async () => {
    const r = await search.query(T, QueryListingSchema.parse({ limit: 100 }) as never);
    const card = (id: string) => r.items.find((x) => x.id === id) as { licenceRequired?: boolean; organic?: string } | undefined;
    expect(card(L.lic)?.licenceRequired).toBe(true);
    expect((await regulated.forListing(T, L.lic))?.licenceRequired).toBe(true);
    expect((await regulated.forListing(T, L.ban))?.bannedRegions).toEqual([maharashtra]);
    // the badge in search: valid until today (IST) → certified; until yesterday (IST) → self-declared
    expect(card(L.today)?.organic).toBe('certified');
    expect(card(L.yesterday)?.organic).toBe('self_declared');
  });

  it('the badge and the expiry job agree: badged ⇔ not yet expired, on the Indian day', async () => {
    const badgeToday = (await facts.forListing(T, L.today)).organicCovered;
    const badgeYesterday = (await facts.forListing(T, L.yesterday)).organicCovered;
    const c = await skewed.connect();
    let due: string[] = [];
    try {
      await c.query('BEGIN');
      const tx = { query: (sql: string, params?: unknown[]) => c.query(sql, params as unknown[]), tenantId: '', userId: 'system' } as unknown as TxContext;
      due = (await certs.findDueToExpire(tx, new Date(), 10_000)).map((x) => x.id);
    } finally { await c.query('ROLLBACK').catch(() => undefined); c.release(); }
    expect([badgeToday, due.includes(C.today)]).toEqual([true, false]);
    expect([badgeYesterday, due.includes(C.yesterday)]).toEqual([false, true]);
  });

  it('the expiry job\'s boundary is the Indian midnight, not the session\'s', async () => {
    // valid until `istYesterday`: still valid at 23:59 IST that day, expired at 00:01 IST the next — whatever the session zone says
    const at = (hhmm: string, day: string) => new Date(`${day}T${hhmm}:00+05:30`);
    const dueAt = async (asOf: Date) => {
      const c = await skewed.connect();
      try {
        await c.query('BEGIN');
        const tx = { query: (sql: string, params?: unknown[]) => c.query(sql, params as unknown[]), tenantId: '', userId: 'system' } as unknown as TxContext;
        return (await certs.findDueToExpire(tx, asOf, 10_000)).map((x) => x.id).includes(C.yesterday);
      } finally { await c.query('ROLLBACK').catch(() => undefined); c.release(); }
    };
    expect(await dueAt(at('23:59', istYesterday))).toBe(false);
    expect(await dueAt(at('00:01', istToday))).toBe(true);
  });
}));
