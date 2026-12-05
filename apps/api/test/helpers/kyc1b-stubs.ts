// test/helpers/kyc1b-stubs.ts · PC-56 KYC-1b · STUB VENDORS ON 127.0.0.1 (no real network, ever).
//
//  • startFakeIdentityVendor() — the MADE-UP vendor FakeVendorAdapter speaks (its protocol is ours, invented for tests; it is NOT any
//    real vendor's API — D-12). Its answers deliberately carry MORE than the port allows (a photo, an address, a date of birth, the
//    full number, an XML blob) so the conformance kit can prove the adapter drops them.
//  • startRazorpayXStub() — the RazorpayX Fund Account Validation endpoints exactly as the brief records them from the public docs:
//    POST /v1/fund_accounts/validations, GET /v1/fund_accounts/validations/:id, HTTP Basic auth, and the webhook body
//    `{ event, payload: { "fund_account.validation": { entity } } }`, signed HMAC-SHA256 hex over the raw body.
// Every id, name and number here is synthetic.
import { createServer, IncomingMessage, Server, ServerResponse } from 'node:http';
import { AddressInfo } from 'node:net';
import { createHmac } from 'node:crypto';

export interface Recorded { method: string; path: string; headers: Record<string, string | string[] | undefined>; body: any }

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve) => { let s = ''; req.on('data', (c) => (s += c)); req.on('end', () => resolve(s)); });
}
function send(res: ServerResponse, status: number, body: unknown) { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); }
async function listen(server: Server): Promise<string> {
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}
export const hmacHexOf = (secret: string, raw: string) => createHmac('sha256', secret).update(raw).digest('hex');

// ───────────────────────────────────────── the made-up identity vendor ─────────────────────────────────────────
export const FAKE_VENDOR_KEY = 'test-fake-vendor-key-0000000000';
export const FAKE_VENDOR_CALLBACK_SECRET = 'test-fake-vendor-callback-secret-000';
/** Things a real identity answer might carry that MUST NEVER cross the port. */
export const FAKE_VENDOR_FORBIDDEN = { full_id: '999988887788', photo: 'data:image/jpeg;base64,SYNTHETICPHOTO', address: '12 Synthetic Lane, Testpur', dob: '1990-01-01', xml: '<OfflinePaperlessKyc>SYNTHETIC</OfflinePaperlessKyc>' };

export interface FakeVendorStub {
  url: string; requests: Recorded[];
  /** what GET /sessions/:ref answers next ('verified' | 'failed' | 'pending'), and the name it reports (default: the name sent at start). */
  setOutcome(ref: string, o: { status: 'verified' | 'failed' | 'pending'; name?: string | null; nameMatch?: boolean | null }): void;
  /** every call answers 500 (outage) / hangs (timeout) */
  mode: 'ok' | 'down' | 'hang';
  sessions: Map<string, { reference: string; state: string; name: string | null }>;
  sign(raw: string): string;
  close(): Promise<void>;
}

export async function startFakeIdentityVendor(): Promise<FakeVendorStub> {
  const requests: Recorded[] = [];
  const sessions = new Map<string, { reference: string; state: string; name: string | null }>();
  const outcomes = new Map<string, { status: string; name?: string | null; nameMatch?: boolean | null }>();
  let n = 0;
  const stub: Partial<FakeVendorStub> = { mode: 'ok' };
  const server = createServer(async (req, res) => {
    const raw = await readBody(req);
    const body = raw ? JSON.parse(raw) : null;
    requests.push({ method: req.method ?? '', path: req.url ?? '', headers: req.headers, body });
    if (stub.mode === 'hang') return;   // never answers — the adapter's timeout must fire
    if (stub.mode === 'down') return send(res, 500, { error: 'down' });
    if (req.headers['x-api-key'] !== FAKE_VENDOR_KEY) return send(res, 401, { error: 'key' });
    const url = req.url ?? '';
    if (req.method === 'POST' && url === '/fake-vendor/v1/sessions') {
      const ref = `fv_${++n}_${Date.now().toString(36)}`;
      sessions.set(ref, { reference: body.reference, state: body.state, name: body.name ?? null });
      return send(res, 200, { session_ref: ref, redirect_url: `https://fake-vendor.invalid/consent?ref=${ref}` });
    }
    const m = /^\/fake-vendor\/v1\/sessions\/([A-Za-z0-9_\-]+)$/.exec(url);
    if (req.method === 'GET' && m) {
      const s = sessions.get(m[1]);
      if (!s) return send(res, 404, { error: 'unknown' });
      const o = outcomes.get(m[1]) ?? { status: 'verified' };
      if (o.status === 'pending') return send(res, 200, { session_ref: m[1], status: 'pending' });
      if (o.status === 'failed') return send(res, 200, { session_ref: m[1], status: 'failed', reason: 'declined', ...FAKE_VENDOR_FORBIDDEN });
      const name = o.name === undefined ? s.name : o.name;
      return send(res, 200, { session_ref: m[1], status: 'verified', id_last4: '7788', name, name_match: o.nameMatch ?? true, valid_at: '2026-12-01T10:00:00Z', ...FAKE_VENDOR_FORBIDDEN });
    }
    if (req.method === 'POST' && url === '/fake-vendor/v1/pan') {
      return send(res, 200, { request_id: `fvp_${++n}`, status: 'verified', pan_last4: String(body.pan).slice(-4), name: body.name, name_match: true, pan: body.pan, father_name: 'Synthetic Father', dob: FAKE_VENDOR_FORBIDDEN.dob });
    }
    if (req.method === 'POST' && url === '/fake-vendor/v1/gstin') {
      return send(res, 200, { request_id: `fvg_${++n}`, status: 'verified', gstin_last4: String(body.gstin).slice(-4), legal_name: 'Synthetic Traders', gstin: body.gstin, address: FAKE_VENDOR_FORBIDDEN.address });
    }
    return send(res, 404, { error: 'route' });
  });
  const url = await listen(server);
  return Object.assign(stub, {
    url, requests, sessions,
    setOutcome: (ref: string, o: { status: 'verified' | 'failed' | 'pending'; name?: string | null; nameMatch?: boolean | null }) => { outcomes.set(ref, o); },
    sign: (raw: string) => hmacHexOf(FAKE_VENDOR_CALLBACK_SECRET, raw),
    close: () => new Promise<void>((r) => { server.closeAllConnections?.(); server.close(() => r()); }),
  }) as FakeVendorStub;
}

// ───────────────────────────────────────── RazorpayX Fund Account Validation ─────────────────────────────────────────
export const RZPX_KEY_ID = 'rzp_test_kyc1bSynthetic';
export const RZPX_KEY_SECRET = 'test-razorpayx-key-secret-kyc1b-000';
export const RZPX_WEBHOOK_SECRET = 'test-razorpayx-webhook-secret-kyc1b-0';
export const RZPX_SOURCE_ACCOUNT = '0000000000111122';

export interface RazorpayXStub {
  url: string; requests: Recorded[];
  entities: Map<string, any>;
  /** answer the next POST with this HTTP status (e.g. 400 / 503); null = 200 created */
  nextPostStatus: number | null;
  /** mark a validation completed / failed (what GET answers and what `webhook()` sends) */
  complete(favId: string, r: { accountStatus: 'active' | 'invalid'; registeredName: string; score?: number }): any;
  fail(favId: string, reason?: string): any;
  /** the raw webhook body for an entity, and its signature */
  webhook(favId: string): { raw: string; signature: string; event: string };
  close(): Promise<void>;
}

export async function startRazorpayXStub(): Promise<RazorpayXStub> {
  const requests: Recorded[] = [];
  const entities = new Map<string, any>();
  let n = 0;
  const stub: Partial<RazorpayXStub> = { nextPostStatus: null };
  const server = createServer(async (req, res) => {
    const raw = await readBody(req);
    const body = raw ? JSON.parse(raw) : null;
    requests.push({ method: req.method ?? '', path: req.url ?? '', headers: req.headers, body });
    const expected = 'Basic ' + Buffer.from(`${RZPX_KEY_ID}:${RZPX_KEY_SECRET}`).toString('base64');
    if (req.headers.authorization !== expected) return send(res, 401, { error: { code: 'BAD_REQUEST_ERROR', description: 'auth' } });
    if (req.method === 'POST' && req.url === '/v1/fund_accounts/validations') {
      if (stub.nextPostStatus) { const s = stub.nextPostStatus; stub.nextPostStatus = null; return send(res, s, { error: { code: 'BAD_REQUEST_ERROR', description: 'synthetic' } }); }
      const id = `fav_Kyc1b${String(++n).padStart(6, '0')}`;
      const e = { id, entity: 'fund_account.validation', fund_account: { id: body.fund_account.id, entity: 'fund_account', bank_account: { name: 'SYNTHETIC HOLDER', account_number: '000011112222', ifsc: 'TEST0000001' } },
        status: 'created', amount: body.amount, currency: body.currency, notes: body.notes, results: { account_status: null, registered_name: null, details: null, name_match_score: null }, created_at: Math.floor(Date.now() / 1000), utr: null, status_details: null };
      entities.set(id, e);
      return send(res, 200, e);
    }
    const m = /^\/v1\/fund_accounts\/validations\/(fav_[A-Za-z0-9]+)$/.exec(req.url ?? '');
    if (req.method === 'GET' && m) { const e = entities.get(m[1]); return e ? send(res, 200, e) : send(res, 404, { error: { code: 'BAD_REQUEST_ERROR' } }); }
    return send(res, 404, { error: 'route' });
  });
  const url = await listen(server);
  return Object.assign(stub, {
    url, requests, entities,
    complete(favId: string, r: { accountStatus: 'active' | 'invalid'; registeredName: string; score?: number }) {
      const e = entities.get(favId);
      Object.assign(e, { status: 'completed', utr: 'SYNUTR000000001', results: { account_status: r.accountStatus, registered_name: r.registeredName, details: null, name_match_score: r.score ?? null } });
      return e;
    },
    fail(favId: string, reason = 'beneficiary_bank_offline') {
      const e = entities.get(favId);
      // the documented failed sample: empty-string account_status / registered_name, null utr and score
      Object.assign(e, { status: 'failed', utr: null, results: { account_status: '', registered_name: '', details: null, name_match_score: null }, status_details: { source: 'beneficiary_bank', reason, description: 'synthetic' } });
      return e;
    },
    webhook(favId: string) {
      const e = entities.get(favId);
      const event = e.status === 'failed' ? 'fund_account.validation.failed' : 'fund_account.validation.completed';
      const raw = JSON.stringify({ entity: 'event', account_id: 'acc_Synthetic000001', event, contains: ['fund_account.validation'], payload: { 'fund_account.validation': { entity: e } }, created_at: Math.floor(Date.now() / 1000) });
      return { raw, signature: hmacHexOf(RZPX_WEBHOOK_SECRET, raw), event };
    },
    close: () => new Promise<void>((r) => { server.closeAllConnections?.(); server.close(() => r()); }),
  }) as RazorpayXStub;
}
