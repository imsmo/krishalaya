// src/__tests__/follow20-provider-reference.spec.ts · PC-56 FOLLOW-20 — A REAL RAZORPAYX PAYOUT CAN BE SENT AND SETTLED (unit; no database,
// NO NETWORK: global fetch is replaced by an in-memory provider that refuses any URL other than http://provider.invalid).
//
//   (1) P-1 `providerReferenceFor` = payouts.id: ≤ 40 characters and inside RazorpayX's idempotency-header rule (4–36, no ':') for the row
//       shape of EVERY producer (requestPayout, loan disbursement, co-op run — their idempotency_key forms are read from the source), where
//       `idempotency_key` itself breaks the rules; the three producers are the only INSERTs into payouts and each writes a fresh uuid id;
//   (2) P-1 / P-2 the create body: `reference_id` and `x-payout-idempotency` are the SAME provider reference; `notes` is EXACTLY
//       { tenant_id, payout_id } — no other note; the body's other keys are unchanged;
//   (3) P-1 createPayout (through PayoutService.execute) and getPayoutStatus (through PayoutReconciliationService.reconcile) use the SAME
//       reference for the same payout, by list (no gateway id: the send timed out) and by id (the entity check compares it);
//   (4) P-3 migration 0276: the flag row, OFF, ON CONFLICT DO NOTHING, a DO-block that asserts OFF, and nothing else; the same row as seed 0009.
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { join, resolve } from 'node:path';
import { uuidv7 } from '../core/database/uuid.util';
import { Payout, PayoutProps } from '../modules/payments/domain/payout.entity';
import { providerReferenceFor, PROVIDER_REFERENCE_MAX } from '../modules/payments/domain/payout-provider-reference';
import { RazorpayXGateway } from '../modules/payments/gateway/razorpayx.gateway';
import { PayoutService } from '../modules/payments/services/payout.service';
import { PayoutReconciliationService } from '../modules/payments/services/payout-reconciliation.service';
import { PAYOUT_RECON_GRACE_MINUTES } from '../modules/payments/domain/payout-recon';
import { InfraError } from '../shared/errors/app-error';

const REPO = resolve(__dirname, '../../../..');
const read = (rel: string) => readFileSync(resolve(REPO, rel), 'utf8');
const fresh = () => randomBytes(24).toString('hex');
/** RazorpayX's documented X-Payout-Idempotency rule (make-request page): 4–36 characters of letters, digits, hyphen, underscore, space. */
const HEADER_RULE = /^[A-Za-z0-9_ -]{4,36}$/;

/** The idempotency_key each producer writes, read from its own source (so a changed producer changes this test's input, not its claim). */
const PRODUCERS = [
  { file: 'apps/api/src/modules/payments/services/payout.service.ts', template: 'payout:${id}', key: (id: string) => `payout:${id}` },
  { file: 'apps/api/src/modules/fintech/repositories/loan-disbursement.repository.ts', template: 'loan-disb:${p.runId}:${p.applicationId}', key: () => `loan-disb:${uuidv7()}:${uuidv7()}` },
  { file: 'apps/api/src/modules/memberships/repositories/coop-payout.repository.ts', template: 'coop-run:${p.runId}:${p.userId}', key: () => `coop-run:${uuidv7()}:${uuidv7()}` },
];

const props = (o: Partial<PayoutProps> = {}): PayoutProps => {
  const id = o.id ?? uuidv7();
  return {
    id, tenantId: 't-f20', userId: 'u-f20', bankAccountId: 'b-f20', purposeId: 'pp', referenceType: null, referenceId: null, amountMinor: 27600n,
    currencyCode: 'INR', status: 'processing', priority: 100, providerCode: 'razorpayx', gatewayPayoutId: null, idempotencyKey: `payout:${id}`,
    failureCode: null, failureReason: null, ledgerTxnId: 'txn-f20', batchId: null, createdAt: new Date('2026-12-06T00:00:00Z'), ...o,
  };
};

describe('PC-56 FOLLOW-20 · (1) P-1 the provider reference is payouts.id, inside RazorpayX\'s documented limits for every producer', () => {
  it.each(PRODUCERS.map((p) => [p.file.split('/').pop(), p] as const))('%s: the reference fits (≤ 40, the header rule); idempotency_key does not', (_n, p) => {
    expect(read(p.file)).toContain('`' + p.template + '`');
    for (let i = 0; i < 50; i += 1) {
      const id = uuidv7(); const row = { id, idempotencyKey: p.key(id) };
      const ref = providerReferenceFor(row);
      expect(ref).toBe(id);
      expect(ref.length).toBeLessThanOrEqual(PROVIDER_REFERENCE_MAX);
      expect(ref.length).toBe(36);
      expect(ref).toMatch(HEADER_RULE);
      // why it is not idempotency_key: every producer's key breaks the 40-character body rule AND the header rule
      expect(row.idempotencyKey.length).toBeGreaterThan(PROVIDER_REFERENCE_MAX);
      expect(row.idempotencyKey).not.toMatch(HEADER_RULE);
    }
    expect(PROVIDER_REFERENCE_MAX).toBe(40);
  });
  it('the reference is the id verbatim — never the idempotency_key, whatever the key looks like', () => {
    const id = uuidv7();
    expect(providerReferenceFor({ id, idempotencyKey: `payout:${id}` } as { id: string })).toBe(id);
    expect(providerReferenceFor(Payout.rehydrate(props({ id })))).toBe(id);
  });
  it('the three producers are the ONLY non-test INSERTs into payouts, and each writes id = $1 from a fresh uuidv7()', () => {
    const walk = (d: string): string[] => readdirSync(d).flatMap((f) => {
      const p = join(d, f);
      if (statSync(p).isDirectory()) return f === 'node_modules' || f === '__tests__' || f === 'dist' ? [] : walk(p);
      return /\.ts$/.test(f) && !/\.spec\.ts$/.test(f) ? [p] : [];
    });
    const files = ['apps/api/src', 'apps/admin-api/src', 'apps/worker/src'].flatMap((d) => walk(resolve(REPO, d)));
    const inserting = files.filter((f) => /INSERT INTO payouts\b/.test(readFileSync(f, 'utf8'))).map((f) => f.slice(REPO.length + 1)).sort();
    expect(inserting).toEqual([
      'apps/api/src/modules/fintech/repositories/loan-disbursement.repository.ts',
      'apps/api/src/modules/memberships/repositories/coop-payout.repository.ts',
      'apps/api/src/modules/payments/repositories/payout.repository.ts',
    ]);
    for (const f of inserting) expect([f, /INSERT INTO payouts \(id,/.test(read(f))]).toEqual([f, true]);
    expect(read('apps/api/src/modules/payments/services/payout.service.ts')).toMatch(/const id = uuidv7\(\);[\s\S]*Payout\.queue\(\{ id,/);
    expect(read('apps/api/src/modules/fintech/services/loan-disbursement.service.ts')).toMatch(/const payoutId = uuidv7\(\);\s*await this\.repo\.insertPayout\(tx, \{\s*id: payoutId,/);
    expect(read('apps/api/src/modules/memberships/services/coop-payout.service.ts')).toMatch(/await this\.repo\.insertPayout\(tx, \{\s*id: uuidv7\(\),/);
  });
});

/** An in-memory RazorpayX: POST /v1/payouts creates (deduping on the idempotency header), GET by id and GET by reference_id read.
 *  Any URL outside http://provider.invalid throws — nothing can leave this process. */
function fakeProvider() {
  const byKey = new Map<string, Record<string, any>>();
  const calls: Array<{ method: string; url: string; headers: Record<string, string>; body?: any }> = [];
  let n = 0; let timeoutNextPost = false;
  const json = (status: number, body: unknown) => ({ ok: status >= 200 && status < 300, status, json: async () => body }) as any;
  global.fetch = jest.fn(async (u: any, init: any) => {
    const url = new URL(String(u));
    if (url.origin !== 'http://provider.invalid') throw new Error(`network refused in a test: ${url.origin}`);
    const body = init.body === undefined ? undefined : JSON.parse(init.body);
    calls.push({ method: init.method, url: String(u), headers: init.headers, body });
    if (init.method === 'POST' && url.pathname === '/v1/payouts') {
      const key = init.headers['x-payout-idempotency'];
      const e = byKey.get(key) ?? { id: `pout_f20_${++n}`, entity: 'payout', reference_id: body.reference_id, notes: body.notes, status: 'processing' };
      byKey.set(key, e);
      if (timeoutNextPost) { timeoutNextPost = false; return json(504, {}); }   // it reached the provider; the answer did not reach us
      return json(200, e);
    }
    if (init.method === 'GET' && url.pathname === '/v1/payouts') {
      const ref = url.searchParams.get('reference_id');
      const items = [...byKey.values()].filter((e) => e.reference_id === ref);
      return json(200, { entity: 'collection', count: items.length, items });
    }
    if (init.method === 'GET' && url.pathname.startsWith('/v1/payouts/')) {
      const e = [...byKey.values()].find((x) => x.id === decodeURIComponent(url.pathname.slice('/v1/payouts/'.length)));
      return e ? json(200, e) : json(404, { error: { code: 'BAD_REQUEST_ERROR' } });
    }
    return json(400, { error: { code: 'BAD_REQUEST_ERROR' } });
  }) as any;
  return { calls, byKey, setStatus: (id: string, s: string) => { for (const e of byKey.values()) if (e.id === id) e.status = s; }, timeoutNextPost: () => { timeoutNextPost = true; } };
}
const passThrough = { run: (_dep: string, fn: () => Promise<unknown>) => fn(), configure: () => undefined } as any;
const gateway = () => new RazorpayXGateway({ keyId: 'rzp_test_unit', keySecret: fresh(), accountNumber: '0000000000', baseUrl: 'http://provider.invalid' }, passThrough);

/** PayoutService.execute over mocks (the claimed, processing payout; a verified destination) — the REAL RazorpayX adapter underneath. */
function executor(p: Payout, gw: RazorpayXGateway) {
  const tx = { query: jest.fn() };
  const uow = { run: jest.fn(async (_t: string, fn: (tx: unknown) => unknown) => fn(tx)) };
  const repo = {
    getForUpdate: jest.fn(async () => p), destinationGate: jest.fn(async () => ({ verified: true, active: true })),
    fundAccountRef: jest.fn(async () => 'fa_f20'), update: jest.fn(async () => undefined), bankLast4: jest.fn(async () => '2026'),
  };
  const noop = { write: jest.fn(async () => undefined) };
  const svc = new PayoutService(uow as any, noop as any, {} as any, { observe: jest.fn(), inc: jest.fn() } as any, { post: jest.fn(async () => ({ txnId: 'x' })) } as any, gw, noop as any, repo as any);
  return { svc, repo };
}
/** PayoutReconciliationService.reconcile over mocks (the same payout, past the grace) — the REAL RazorpayX adapter underneath. */
function reconciler(p: Payout, gw: RazorpayXGateway) {
  const tx = { query: jest.fn() };
  const uow = { run: jest.fn(async (_t: string, fn: (tx: unknown) => unknown) => fn(tx)) };
  const repo = { lockForRecon: jest.fn(async () => ({ payout: p, ageMinutes: PAYOUT_RECON_GRACE_MINUTES + 30 })), update: jest.fn(), reconEscalated: jest.fn(async () => false) };
  const settle = { settleProcessing: jest.fn(async (_tx: unknown, _t: string, x: Payout, outcome: string) => { if (outcome === 'processed') x.markSuccess(); else { x.markFailed('x', null); x.reverse(); } }) };
  const noop = { write: jest.fn(async () => undefined) };
  return { svc: new PayoutReconciliationService(uow as any, gw, repo as any, settle as any, noop as any, noop as any), settle };
}

describe('PC-56 FOLLOW-20 · (2) P-1 / P-2 what createPayout sends', () => {
  const realFetch = global.fetch;
  afterAll(() => { global.fetch = realFetch; });

  it('reference_id = x-payout-idempotency = payouts.id; notes = EXACTLY { tenant_id, payout_id }; nothing else changed in the body', async () => {
    const fp = fakeProvider();
    const p = Payout.rehydrate(props());
    const { svc, repo } = executor(p, gateway());
    expect(await svc.execute('t-f20', p.id)).toEqual({ payoutId: p.id, status: 'processing' });
    const post = fp.calls.filter((c) => c.method === 'POST');
    expect(post).toHaveLength(1);
    expect(post[0].headers['x-payout-idempotency']).toBe(p.id);
    expect(post[0].body.reference_id).toBe(p.id);
    expect(post[0].body.reference_id).toBe(post[0].headers['x-payout-idempotency']);
    expect(post[0].body.notes).toEqual({ tenant_id: 't-f20', payout_id: p.id });
    expect(Object.keys(post[0].body.notes).sort()).toEqual(['payout_id', 'tenant_id']);
    expect(Object.keys(post[0].body).sort()).toEqual(['account_number', 'amount', 'currency', 'fund_account_id', 'mode', 'notes', 'purpose', 'queue_if_low_balance', 'reference_id']);
    expect(Object.keys(post[0].headers).sort()).toEqual(['authorization', 'content-type', 'x-payout-idempotency']);
    // no name, phone, account or amount in the notes; the idempotency_key and the wallet keys are untouched
    expect(JSON.stringify(post[0].body.notes)).not.toMatch(/27600|fa_f20|u-f20|b-f20/);
    expect(p.toProps().idempotencyKey).toBe(`payout:${p.id}`);
    expect(p.toProps().gatewayPayoutId).toBe('pout_f20_1');
    expect(repo.update).toHaveBeenCalledTimes(1);
  });
  it('the source: createPayout\'s notes literal names exactly the two keys parse() reads / needs, and tenantId is required on the port', () => {
    const src = read('apps/api/src/modules/payments/gateway/razorpayx.gateway.ts');
    expect(src.match(/notes:\s*\{[^}]*\}/g)).toEqual(['notes: { tenant_id: input.tenantId, payout_id: input.payoutId }']);
    expect(read('apps/api/src/modules/payments/events/handlers/razorpay-webhook.handler.ts')).toContain('entity?.notes?.tenant_id');
    expect(read('apps/api/src/modules/payments/gateway/payout-gateway.port.ts')).toMatch(/\n {2}tenantId: string;/);
  });
});

describe('PC-56 FOLLOW-20 · (3) P-1 create and the status pull use the SAME reference for the same payout', () => {
  const realFetch = global.fetch;
  afterAll(() => { global.fetch = realFetch; });

  it('by id: the provider answers the entity it stored at create; the entity check passes (our reference) and the payout settles', async () => {
    const fp = fakeProvider(); const gw = gateway();
    const p = Payout.rehydrate(props());
    await executor(p, gw).svc.execute('t-f20', p.id);
    fp.setStatus('pout_f20_1', 'processed');
    const r = reconciler(Payout.rehydrate({ ...p.toProps() }), gw);
    expect(await r.svc.reconcile('t-f20', p.id)).toEqual({ outcome: 'settled', status: 'success' });
    const [post, get] = fp.calls;
    expect([post.method, get.method, new URL(get.url).pathname]).toEqual(['POST', 'GET', '/v1/payouts/pout_f20_1']);
    expect(r.settle.settleProcessing).toHaveBeenCalledTimes(1);
  });
  it('by list (the send timed out, no gateway id stored): the pull asks for EXACTLY the reference the create sent, and finds it', async () => {
    const fp = fakeProvider(); const gw = gateway();
    const p = Payout.rehydrate(props());
    fp.timeoutNextPost();
    await expect(executor(p, gw).svc.execute('t-f20', p.id)).rejects.toBeInstanceOf(InfraError);
    expect(p.toProps().gatewayPayoutId).toBeNull();
    fp.setStatus('pout_f20_1', 'processed');
    const r = reconciler(Payout.rehydrate({ ...p.toProps() }), gw);
    expect(await r.svc.reconcile('t-f20', p.id)).toEqual({ outcome: 'settled', status: 'success' });
    const post = fp.calls.find((c) => c.method === 'POST')!; const get = fp.calls.find((c) => c.method === 'GET')!;
    const asked = new URL(get.url).searchParams.get('reference_id');
    expect(asked).toBe(post.body.reference_id);
    expect(asked).toBe(post.headers['x-payout-idempotency']);
    expect(asked).toBe(p.id);
    expect(r.settle.settleProcessing).toHaveBeenCalledWith(expect.anything(), 't-f20', expect.anything(), 'processed', null, 'reconciliation');
  });
});

describe('PC-56 FOLLOW-20 · (4) P-3 migration 0276 carries the payout_reconciliation row, OFF, and nothing else', () => {
  const FILE = 'db/migrations/0276_follow20_payout_recon_flag_row.sql';
  const sql = read(FILE);
  const body = sql.split('\n').filter((l) => !l.trimStart().startsWith('--')).join('\n');
  it('the row: OFF, rollout 100, no rules, ON CONFLICT (key) DO NOTHING; the DO-block raises unless it exists OFF', () => {
    expect(body).toMatch(/INSERT INTO feature_flags \(key, description, is_enabled, rollout_pct, rules\) VALUES\s*\('payout_reconciliation', '(?:[^']|'')*', false, 100, '\{\}'\)\s*ON CONFLICT \(key\) DO NOTHING;/);
    expect(body).toMatch(/IF NOT EXISTS \(SELECT 1 FROM feature_flags WHERE key = 'payout_reconciliation' AND is_enabled = false\) THEN\s*RAISE EXCEPTION/);
  });
  it('nothing else: one INSERT, one DO-block; no grant, revoke, alter, create, drop, update or delete', () => {
    expect(body.match(/\bINSERT INTO\b/g)).toHaveLength(1);
    expect(body.match(/\bDO \$\$/g)).toHaveLength(1);
    expect(body).not.toMatch(/\b(GRANT|REVOKE|ALTER|CREATE|DROP|UPDATE|DELETE|TRUNCATE)\b/i);
  });
  it('the same row as seed core/0009 (description included), and the seed row is OFF', () => {
    const row = (s: string) => s.split('\n').find((l) => l.trimStart().startsWith(`('payout_reconciliation',`))!.trim().replace(/,$/, '');
    expect(row(body)).toBe(row(read('db/seeds/core/0009_feature_flags.sql')));
    expect(row(body)).toMatch(/, false, 100, '\{\}'\)$/);
  });
});
