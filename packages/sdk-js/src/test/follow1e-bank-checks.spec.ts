// @krishalaya/sdk-js · PC-56 FOLLOW-1e (F-13) — `kycDesk.bankChecks` speaks the API's bank-check desk (`kyc/desk/bank-checks`):
// the queue is a GET with no body; a reveal POSTs exactly `{ reason }` and no key; approve / reject POST exactly `{ note }` with the
// Idempotency-Key header. A key the DTO refuses (it is `.strict()`) is never sent, even when a caller passes one anyway. Pinned with a fake fetch.
import { createClient } from '../client';
import type { BankCheckDeskRow, BankCheckReveal, BankCheckView } from '../types';

type Call = { url: string; init: RequestInit };
function fakeFetch(body: unknown) {
  const calls: Call[] = [];
  const fn = (async (url: any, init: any) => { calls.push({ url: String(url), init: init ?? {} }); return { ok: true, status: 200, headers: { get: () => null }, text: async () => JSON.stringify(body) } as any; }) as unknown as typeof fetch;
  return { fn, calls };
}
const client = (answer: unknown) => { const f = fakeFetch({ data: answer }); return { c: createClient({ baseUrl: 'https://api.test', fetchImpl: f.fn, getToken: () => 'tok', retries: 0 }), calls: f.calls }; };
const json = (c: Call) => JSON.parse(String(c.init.body));
const hdr = (c: Call, k: string) => (c.init.headers as Record<string, string>)[k];
const ID = '0190a8b2-0000-7000-8000-00000000b0c1';
const NOTE = 'Passbook seen at the counter; initial only';
const REASON = 'Comparing the passbook copy with the bank record';
const ROW: BankCheckDeskRow = { validationId: ID, bankAccountId: 'ba1', userId: 'u1', accountLast4: '0042', kycName: 'Fixture Member', holderNameTyped: 'F Member',
  nameMatchScore: 61, nameRule: 'token_set', requestedBy: 'u9', createdAt: '2026-12-01T05:00:00.000Z' };
const VIEW: BankCheckView = { validationId: ID, status: 'manual_approved', gate: { verified: true, code: 'BANK_VERIFIED', reason: null } };

describe('FOLLOW-1e · kycDesk.bankChecks · body shapes', () => {
  it('list: GET kyc/desk/bank-checks, no body, no key; the rows back as the API sent them (no registered name field in the type)', async () => {
    const { c, calls } = client([ROW]);
    expect(await c.kycDesk.bankChecks.list()).toEqual([ROW]);
    expect([calls[0].url, calls[0].init.method, calls[0].init.body, hdr(calls[0], 'idempotency-key')]).toEqual(['https://api.test/v1/kyc/desk/bank-checks', 'GET', undefined, undefined]);
  });
  it('reveal: POST …/:id/reveal with exactly { reason } — no key (a read, audited server-side)', async () => {
    const answer: BankCheckReveal = { registeredName: 'FIXTURE MEMBER', nameMatchScore: 61 };
    const { c, calls } = client(answer);
    expect(await c.kycDesk.bankChecks.reveal(ID, { reason: REASON })).toEqual(answer);
    expect([calls[0].url, calls[0].init.method]).toEqual([`https://api.test/v1/kyc/desk/bank-checks/${ID}/reveal`, 'POST']);
    expect(json(calls[0])).toEqual({ reason: REASON });
    expect(hdr(calls[0], 'idempotency-key')).toBeUndefined();
  });
  it('approve / reject: POST …/:id/approve|reject with exactly { note } and the Idempotency-Key header', async () => {
    const { c, calls } = client(VIEW);
    expect(await c.kycDesk.bankChecks.approve(ID, { note: NOTE }, 'k-approve')).toEqual(VIEW);
    await c.kycDesk.bankChecks.reject(ID, { note: NOTE }, 'k-reject');
    expect(calls.map((x) => `${x.init.method} ${x.url.replace('https://api.test/v1/', '')}`)).toEqual([`POST kyc/desk/bank-checks/${ID}/approve`, `POST kyc/desk/bank-checks/${ID}/reject`]);
    expect(calls.map(json)).toEqual([{ note: NOTE }, { note: NOTE }]);
    expect(calls.map((x) => hdr(x, 'idempotency-key'))).toEqual(['k-approve', 'k-reject']);
  });
  it('a key the strict DTO refuses, passed anyway (a cast), is NOT sent; the id is path-encoded', async () => {
    const { c, calls } = client(VIEW);
    await c.kycDesk.bankChecks.approve('a/b', { note: NOTE, decision: 'reject', registeredName: 'x' } as unknown as { note: string }, 'k1');
    await c.kycDesk.bankChecks.reveal('a/b', { reason: REASON, note: 'x' } as unknown as { reason: string });
    expect(calls.map((x) => Object.keys(json(x)))).toEqual([['note'], ['reason']]);
    expect(calls[0].url).toBe('https://api.test/v1/kyc/desk/bank-checks/a%2Fb/approve');
  });
});
