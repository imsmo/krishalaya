// modules/identity/__tests__/kyc1c-provider-forget.spec.ts · PC-56 KYC-1c (D-18) · unit.
// The documented RazorpayX fund-account deactivation, mapped purely; the adapter sends exactly the documented request; the job records
// outcomes, clears the provider id when final, backs off a failure, and closes the erasure through the definer function. Live proof
// (Postgres + a stub RazorpayX on 127.0.0.1) is kyc1c-erased-gone.integration.spec.ts.
import { createServer, IncomingMessage, Server } from 'node:http';
import { AddressInfo } from 'node:net';
import { mapDeactivationResponse, CONTACT_DEACTIVATION_UNDOCUMENTED } from '../gateway/fund-account-deactivation.port';
import { RazorpayXFundAccountDeactivator } from '../gateway/razorpayx-fund-account-deactivation.adapter';
import { SandboxFundAccountDeactivator } from '../gateway/sandbox-fund-account-deactivation.adapter';
import { PayoutProviderForgetJob, forgetBackoffSeconds } from '../jobs/payout-provider-forget.job';
import { ERASURE_MATRIX, ERASURE_PROVIDER_TAIL } from '../domain/erasure.rules';
import { ResilienceService } from '../../../core/resilience/resilience.service';

const metrics = { inc: jest.fn(), observe: jest.fn() };

describe('KYC-1c · mapDeactivationResponse (pure)', () => {
  it('2xx with active:false → deactivated', () => {
    expect(mapDeactivationResponse(200, { id: 'fa_SynX0001', entity: 'fund_account', active: false })).toEqual({ kind: 'deactivated' });
  });
  it('2xx that does NOT say inactive is not trusted → retry', () => {
    expect(mapDeactivationResponse(200, { id: 'fa_SynX0001', active: true })).toEqual({ kind: 'retry', code: 'response_not_inactive' });
    expect(mapDeactivationResponse(200, {})).toEqual({ kind: 'retry', code: 'response_not_inactive' });
  });
  it('4xx "is not a valid id" → already gone (recorded, never retried)', () => {
    expect(mapDeactivationResponse(400, { error: { code: 'BAD_REQUEST_ERROR', description: 'fa_SynX0001 is not a valid id' } }))
      .toEqual({ kind: 'already_gone' });
    expect(mapDeactivationResponse(404, { error: { description: 'The id provided IS NOT A VALID ID' } })).toEqual({ kind: 'already_gone' });
  });
  it('other 4xx → refused (final, by code); 401/403/429/5xx → retry', () => {
    expect(mapDeactivationResponse(400, { error: { description: 'something else' } })).toEqual({ kind: 'refused', code: 'http_400' });
    expect(mapDeactivationResponse(401, {})).toEqual({ kind: 'retry', code: 'http_401' });
    expect(mapDeactivationResponse(403, {})).toEqual({ kind: 'retry', code: 'http_403' });
    expect(mapDeactivationResponse(429, {})).toEqual({ kind: 'retry', code: 'http_429' });
    expect(mapDeactivationResponse(503, {})).toEqual({ kind: 'retry', code: 'http_503' });
  });
  it('the contact is refused by name, and the evidence classes are not executor classes', () => {
    expect(CONTACT_DEACTIVATION_UNDOCUMENTED).toBe('contact_deactivation_undocumented');
    expect(ERASURE_PROVIDER_TAIL.razorpayx_contacts.action).toBe('refused');
    expect(ERASURE_PROVIDER_TAIL.razorpayx_contacts.what).toContain('contact_deactivation_undocumented');
    for (const k of Object.keys(ERASURE_PROVIDER_TAIL)) expect(ERASURE_MATRIX).not.toHaveProperty(k);
  });
  it('the media matrix line no longer says there is no purge path', () => {
    expect(ERASURE_MATRIX.media_assets.what).toContain('media-storage-purge');
    expect(ERASURE_MATRIX.media_assets.what).not.toMatch(/no purge path/i);
  });
});

describe('KYC-1c · RazorpayX adapter sends exactly the documented request', () => {
  let server: Server; let base: string;
  const seen: { method?: string; url?: string; auth?: string; body: string }[] = [];
  let reply: { status: number; body: unknown } = { status: 200, body: { active: false } };
  beforeAll(async () => {
    server = createServer((req: IncomingMessage, res) => {
      let b = ''; req.on('data', (c) => { b += c; });
      req.on('end', () => {
        seen.push({ method: req.method, url: req.url, auth: req.headers.authorization, body: b });
        res.writeHead(reply.status, { 'content-type': 'application/json' }); res.end(JSON.stringify(reply.body));
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(async () => { await new Promise((r) => server.close(r)); });

  const make = () => new RazorpayXFundAccountDeactivator({ keyId: 'rzp_test_synthetic', keySecret: 'synthetic', baseUrl: base, timeoutMs: 2000 },
    new ResilienceService(metrics as never));

  it('PATCH /v1/fund_accounts/:id, Basic key:secret, body {"active": false} → deactivated', async () => {
    seen.length = 0; reply = { status: 200, body: { id: 'fa_SynX0001', entity: 'fund_account', active: false } };
    expect(await make().deactivate('fa_SynX0001')).toEqual({ kind: 'deactivated' });
    expect(seen).toHaveLength(1);
    expect(seen[0].method).toBe('PATCH');
    expect(seen[0].url).toBe('/v1/fund_accounts/fa_SynX0001');
    expect(seen[0].auth).toBe('Basic ' + Buffer.from('rzp_test_synthetic:synthetic').toString('base64'));
    expect(JSON.parse(seen[0].body)).toEqual({ active: false });
  });
  it('never calls a contacts endpoint', () => {
    expect(seen.every((s) => !String(s.url).includes('/contacts'))).toBe(true);
  });
  it('"is not a valid id" → already_gone, one call', async () => {
    seen.length = 0; reply = { status: 400, body: { error: { code: 'BAD_REQUEST_ERROR', description: 'fa_SynGone001 is not a valid id' } } };
    expect(await make().deactivate('fa_SynGone001')).toEqual({ kind: 'already_gone' });
    expect(seen).toHaveLength(1);
  });
  it('a 5xx degrades to retry (retried once — the call is idempotent), never throws', async () => {
    seen.length = 0; reply = { status: 502, body: {} };
    expect(await make().deactivate('fa_SynX0001')).toEqual({ kind: 'retry', code: 'http_502' });
    expect(seen).toHaveLength(2);
  });
  it('unreachable → retry provider_unreachable', async () => {
    const d = new RazorpayXFundAccountDeactivator({ keyId: 'k', keySecret: 's', baseUrl: 'http://127.0.0.1:1', timeoutMs: 500 }, new ResilienceService(metrics as never));
    expect(await d.deactivate('fa_SynX0001')).toEqual({ kind: 'retry', code: 'provider_unreachable' });
  });
  it('the sandbox never reports done', async () => {
    expect(await new SandboxFundAccountDeactivator().deactivate()).toEqual({ kind: 'retry', code: 'provider_not_configured' });
  });
});

describe('KYC-1c · payout-provider-forget job', () => {
  const norm = (s: string) => s.replace(/\s+/g, ' ').trim();
  function pool(rows: { id: string; request_id: string; fund_account_ref: string; attempts: number }[]) {
    const calls: { sql: string; p: unknown[] }[] = [];
    return { calls, query: jest.fn(async (sql: string, p: unknown[] = []) => {
      const s = norm(sql); calls.push({ sql: s, p });
      if (s.startsWith('SELECT id, request_id, fund_account_ref')) return { rows, rowCount: rows.length };
      if (s.startsWith('SELECT kv_payout_forget_close')) return { rows: [{ closed: true }], rowCount: 1 };
      return { rows: [], rowCount: 1 };
    }) };
  }
  it('records each outcome, clears the provider id when final, backs off a failure, closes each touched erasure once', async () => {
    const p = pool([
      { id: 'r1', request_id: 'dsr1', fund_account_ref: 'fa_SynA0001', attempts: 0 },
      { id: 'r2', request_id: 'dsr1', fund_account_ref: 'fa_SynB0001', attempts: 0 },
      { id: 'r3', request_id: 'dsr2', fund_account_ref: 'fa_SynC0001', attempts: 2 },
      { id: 'r4', request_id: 'dsr3', fund_account_ref: 'fa_SynD0001', attempts: 0 },
    ]);
    const answers: Record<string, unknown> = {
      fa_SynA0001: { kind: 'deactivated' }, fa_SynB0001: { kind: 'already_gone' }, fa_SynC0001: { kind: 'retry', code: 'http_503' },
      fa_SynD0001: { kind: 'refused', code: 'http_400' },
    };
    const job = new PayoutProviderForgetJob(1, { providerCode: 'razorpayx', deactivate: async (id: string) => answers[id] as never }, metrics as never);
    const rep = await job.sweep(p as never);
    expect(rep).toEqual({ tried: 4, deactivated: 1, alreadyGone: 1, refused: 1, retry: 1, closed: 2 });
    const finals = p.calls.filter((c) => c.sql.includes('SET status = $2, fund_account_ref = NULL'));
    expect(finals.map((c) => c.p)).toEqual([['r1', 'deactivated', null], ['r2', 'already_gone', null], ['r4', 'provider_refused', 'http_400']]);
    const retry = p.calls.find((c) => c.sql.includes('SET attempts = $2, last_error = $3'))!;
    expect(retry.p).toEqual(['r3', 3, 'http_503', forgetBackoffSeconds(3)]);
    const closes = p.calls.filter((c) => c.sql.startsWith('SELECT kv_payout_forget_close')).map((c) => c.p[0]);
    expect(closes).toEqual(['dsr1', 'dsr3']);                       // dsr2 still owes a call — not closed
    expect(p.calls[0].p).toEqual(['razorpayx']);                     // only rows for THIS provider
  });
  it('an adapter that throws degrades to retry, never crashes the sweep', async () => {
    const p = pool([{ id: 'r1', request_id: 'dsr1', fund_account_ref: 'fa_SynA0001', attempts: 0 }]);
    const job = new PayoutProviderForgetJob(1, { providerCode: 'razorpayx', deactivate: async () => { throw new Error('boom'); } });
    expect(await job.sweep(p as never)).toMatchObject({ retry: 1, closed: 0 });
  });
  it('backoff 5 min doubling, capped 24 h', () => {
    expect([1, 2, 3].map(forgetBackoffSeconds)).toEqual([300, 600, 1200]);
    expect(forgetBackoffSeconds(99)).toBe(86_400);
  });
});
