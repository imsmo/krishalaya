// modules/identity/__tests__/kyc1b-vendor-doors.spec.ts · PC-56 KYC-1b · §C UNIT.
// GSTIN check character · the name normaliser + rule (D-13) · the ₹1 check's state machine and payout-gate view · the documented
// RazorpayX FAV request shape against a stub on 127.0.0.1 · the webhook mapping (completed / failed / invalid) · the receipt redaction ·
// the signed-path delegation (a wrong signature never reaches identity) · the service: idempotent repeat, switch OFF, a mismatch needs a
// second person, and the registered name is stored nowhere. All values synthetic.
import { gstinCheckChar, isValidGstin, maskGstin, normaliseGstin } from '../domain/gstin';
import { decideNameMatch, nameMatchRuleOf, nameTokens, normaliseName } from '../domain/name-match';
import {
  BANK_VALIDATION_STATUSES, canBankValidationTransition, assertBankValidationTransition, IllegalBankValidationTransitionError,
  outcomeOf, bankGateView, bankReviewRefusals, pennyNameResultFor, bankValidationPasses, isTerminalBankValidation,
} from '../domain/bank-validation.state';
import { mapFavEntity, FavResult } from '../gateway/fund-account-validation.port';
import { RazorpayXFundAccountValidator, FundAccountValidationError } from '../gateway/razorpayx-fund-account-validation.adapter';
import { favWebhookDelegate, FAV_WEBHOOK_EVENTS } from '../events/handlers/fund-account-validation.webhook';
import { redactRazorpayxForReceipt, RazorpayxEventRegistry } from '../../../core/webhooks/razorpayx-event.registry';
import { RazorpayPayoutWebhookHandler } from '../../payments/events/handlers/razorpay-webhook.handler';
import { ResilienceService } from '../../../core/resilience/resilience.service';
import { BankValidationService } from '../services/bank-validation.service';
import { BankValidationReviewRefusedError, KycSpendRefusedError } from '../domain/identity.errors';
import { spendDecision } from '../domain/kyc-spend';
import {
  startRazorpayXStub, RazorpayXStub, RZPX_KEY_ID, RZPX_KEY_SECRET, RZPX_SOURCE_ACCOUNT, RZPX_WEBHOOK_SECRET, hmacHexOf,
} from '../../../../test/helpers/kyc1b-stubs';

const noMetrics = { inc() {}, observe() {}, gauge() {} } as any;

// ───────────────────────────────────────── GSTIN ─────────────────────────────────────────
describe('GSTIN check character (mod-36, local — before any vendor call)', () => {
  it('the public sample and synthetic values check out; one wrong character does not', () => {
    expect(gstinCheckChar('27AAPFU0939F1Z')).toBe('V');
    for (const g of ['27AAPFU0939F1ZV', '24ABCDE1234F1Z6', '29AAAAA0000A1ZY', '07ZZZZZ9999Z9Z2']) expect(isValidGstin(g)).toBe(true);
    for (const g of ['27AAPFU0939F1ZW', '24ABCDE1234F1Z7', '24ABCDE1234F1Y6', '24ABCDE1234F0Z6', '24ABCDE1234F1Z', '']) expect(isValidGstin(g)).toBe(false);
  });
  it('normalises case and spaces; masks to state code + last four', () => {
    expect(normaliseGstin(' 24abcde 1234f1z6 ')).toBe('24ABCDE1234F1Z6');
    expect(isValidGstin(normaliseGstin('24abcde1234f1z6'))).toBe(true);
    expect(maskGstin('24ABCDE1234F1Z6')).toBe('24XXXXXXXXXF1Z6');
  });
});

// ───────────────────────────────────────── the name rule (D-13) ─────────────────────────────────────────
describe('name normaliser + rule (server-side, token set; the vendor score is never the vote)', () => {
  it('normalises case, honorifics, dotted initials, M/s, punctuation and digits', () => {
    expect(nameTokens('Shri. R.K. SHARMA')).toEqual(['r', 'k', 'sharma']);
    expect(nameTokens('M/s Synthetic Traders 2')).toEqual(['synthetic', 'traders']);
    expect(normaliseName('  Devi,  Asha  ')).toBe('asha devi');
    expect(normaliseName('ＡＳＨＡ Devi')).toBe('asha devi');   // NFKC: full-width letters
    expect(nameTokens(null)).toEqual([]);
  });
  it('exact_token_set: same tokens in any order match; a missing / extra / different token does not', () => {
    expect(decideNameMatch('Asha Devi', 'DEVI ASHA').match).toBe(true);
    expect(decideNameMatch('Smt Asha Devi', 'Asha Devi').match).toBe(true);
    expect(decideNameMatch('Asha Devi', 'Asha Rani Devi')).toEqual({ match: false, rule: 'exact_token_set', reason: 'tokens_differ' });
    expect(decideNameMatch('R K Sharma', 'Ravi Kumar Sharma').match).toBe(false);
    expect(decideNameMatch(null, 'Asha Devi')).toEqual({ match: false, rule: 'exact_token_set', reason: 'name_missing' });
    expect(decideNameMatch('Asha Devi', '')).toMatchObject({ match: false, reason: 'name_missing' });
  });
  it('initials_allowed (an opt-in setting): an initial may stand for the word it starts — one-to-one, never a different word', () => {
    expect(decideNameMatch('R K Sharma', 'Ravi Kumar Sharma', 'initials_allowed').match).toBe(true);
    expect(decideNameMatch('R.K. Sharma', 'Ravi Sharma', 'initials_allowed').match).toBe(false);
    expect(decideNameMatch('S K Sharma', 'Ravi Kumar Sharma', 'initials_allowed').match).toBe(false);
    expect(decideNameMatch('Ravi Sharma', 'Ravi Verma', 'initials_allowed').match).toBe(false);
  });
  it('MUTANT GUARD · a perfect vendor score never turns a different name into a match (and a zero never spoils a real one)', () => {
    expect(decideNameMatch('Asha Devi', 'Someone Else', 'exact_token_set', 100).match).toBe(false);
    expect(decideNameMatch('Asha Devi', 'Asha Devi', 'exact_token_set', 0).match).toBe(true);
  });
  it('an unknown setting value falls back to the conservative exact rule', () => {
    expect(nameMatchRuleOf('initials_allowed')).toBe('initials_allowed');
    for (const v of ['fuzzy', null, 80, undefined, { rule: 'x' }]) expect(nameMatchRuleOf(v)).toBe('exact_token_set');
  });
});

// ───────────────────────────────────────── the ₹1 check's state machine ─────────────────────────────────────────
describe('bank-validation.state (Law 5)', () => {
  it('the moves, and only those', () => {
    expect([...BANK_VALIDATION_STATUSES]).toEqual(['requested', 'created', 'verified', 'name_mismatch', 'failed', 'invalid', 'manual_approved', 'manual_rejected']);
    expect(canBankValidationTransition('requested', 'created')).toBe(true);
    expect(canBankValidationTransition('requested', 'verified')).toBe(false);
    expect(canBankValidationTransition('created', 'verified')).toBe(true);
    expect(canBankValidationTransition('name_mismatch', 'manual_approved')).toBe(true);
    expect(canBankValidationTransition('name_mismatch', 'verified')).toBe(false);
    for (const t of ['verified', 'failed', 'invalid', 'manual_approved', 'manual_rejected'] as const) {
      expect(isTerminalBankValidation(t)).toBe(true);
      for (const to of BANK_VALIDATION_STATUSES) expect(canBankValidationTransition(t, to)).toBe(false);
    }
    expect(() => assertBankValidationTransition('failed', 'verified')).toThrow(IllegalBankValidationTransitionError);
  });
  it('MUTANT GUARD · outcomeOf: failed is never verified, whatever else the payload says; invalid next; then OUR name rule', () => {
    expect(outcomeOf({ vendorStatus: 'failed', accountStatus: 'active', nameMatch: true }, 'beneficiary_bank_offline')).toEqual({ status: 'failed', reason: 'beneficiary_bank_offline' });
    expect(outcomeOf({ vendorStatus: 'failed', accountStatus: null, nameMatch: false })).toEqual({ status: 'failed', reason: 'vendor_failed' });
    expect(outcomeOf({ vendorStatus: 'created', accountStatus: 'active', nameMatch: true })).toEqual({ status: 'created' });
    expect(outcomeOf({ vendorStatus: 'completed', accountStatus: 'invalid', nameMatch: true })).toEqual({ status: 'invalid', reason: 'account_invalid' });
    expect(outcomeOf({ vendorStatus: 'completed', accountStatus: null, nameMatch: true })).toEqual({ status: 'failed', reason: 'account_status_unknown' });
    expect(outcomeOf({ vendorStatus: 'completed', accountStatus: 'active', nameMatch: false })).toEqual({ status: 'name_mismatch' });
    expect(outcomeOf({ vendorStatus: 'completed', accountStatus: 'active', nameMatch: true })).toEqual({ status: 'verified' });
  });
  it('only verified and manual_approved open the gate; the account carries the name result', () => {
    expect(BANK_VALIDATION_STATUSES.filter(bankValidationPasses)).toEqual(['verified', 'manual_approved']);
    expect(BANK_VALIDATION_STATUSES.map(pennyNameResultFor)).toEqual([null, null, 'match', 'mismatch', null, null, 'manual_approved', 'manual_rejected']);
  });
  it('the second person: never the owner, never the requester, with the permission and a real note — every refusal at once', () => {
    const v = { status: 'name_mismatch' as const, userId: 'owner', requestedBy: 'adder' };
    expect(bankReviewRefusals(v, { userId: 'owner', canReview: true }, 'x'.repeat(20))).toEqual(['OWN_ACCOUNT']);
    expect(bankReviewRefusals(v, { userId: 'adder', canReview: true }, 'x'.repeat(20))).toEqual(['MAKER_IS_CHECKER']);
    expect(bankReviewRefusals({ ...v, status: 'verified' as any }, { userId: 'owner', canReview: false }, 'short')).toEqual(['NO_PERMISSION', 'NOT_A_MISMATCH', 'OWN_ACCOUNT', 'NOTE_REQUIRED']);
    expect(bankReviewRefusals(v, { userId: 'desk', canReview: true }, 'Passbook checked at the counter today')).toEqual([]);
  });
  it('E-4 · the gate view, by name: verified only with penny AND a passing name; switch OFF says switched_off, never "pending"', () => {
    const at = '2026-12-01T00:00:00Z';
    expect(bankGateView({ pennyVerifiedAt: at, pennyNameResult: 'match' }, 'verified', false)).toEqual({ verified: true, code: 'BANK_VERIFIED', reason: null });
    expect(bankGateView({ pennyVerifiedAt: at, pennyNameResult: 'manual_approved' }, 'manual_approved', true).verified).toBe(true);
    expect(bankGateView({ pennyVerifiedAt: at, pennyNameResult: null }, null, true)).toEqual({ verified: false, code: 'BANK_NOT_VERIFIED', reason: 'not_checked' });
    expect(bankGateView({ pennyVerifiedAt: null, pennyNameResult: null }, null, false).reason).toBe('switched_off');
    expect(bankGateView({ pennyVerifiedAt: null, pennyNameResult: null }, 'created', true).reason).toBe('in_progress');
    expect(bankGateView({ pennyVerifiedAt: null, pennyNameResult: 'mismatch' }, 'name_mismatch', true).reason).toBe('name_mismatch');
    expect(bankGateView({ pennyVerifiedAt: null, pennyNameResult: 'manual_rejected' }, 'manual_rejected', true).reason).toBe('rejected');
    expect(bankGateView({ pennyVerifiedAt: null, pennyNameResult: null }, 'invalid', true).reason).toBe('invalid');
    expect(bankGateView({ pennyVerifiedAt: null, pennyNameResult: null }, 'failed', true).reason).toBe('failed');
  });
});

// ───────────────────────────────────────── the documented entity → FavResult ─────────────────────────────────────────
const completed = (over: Record<string, unknown> = {}) => ({
  id: 'fav_Syn0000000001', entity: 'fund_account.validation', status: 'completed', utr: 'SYNUTR000000001',
  results: { account_status: 'active', registered_name: 'ASHA DEVI', details: null, name_match_score: 91 }, status_details: null, ...over,
});
describe('mapFavEntity (the documented entity shape, the POST answer / GET / webhook alike)', () => {
  it('completed · active · name', () => {
    expect(mapFavEntity(completed())).toEqual({ favId: 'fav_Syn0000000001', status: 'completed', accountStatus: 'active', registeredName: 'ASHA DEVI', nameMatchScore: 91, utr: 'SYNUTR000000001', failureReason: null });
  });
  it('the documented failed sample: empty-string account status and name, null utr and score', () => {
    const f = mapFavEntity({ id: 'fav_Syn0000000002', status: 'failed', utr: null, results: { account_status: '', registered_name: '', name_match_score: null }, status_details: { reason: 'beneficiary_bank_offline' } });
    expect(f).toEqual({ favId: 'fav_Syn0000000002', status: 'failed', accountStatus: null, registeredName: null, nameMatchScore: null, utr: null, failureReason: 'beneficiary_bank_offline' });
  });
  it('invalid account; a score outside 0–100 is clamped; garbage is refused', () => {
    expect(mapFavEntity(completed({ results: { account_status: 'invalid', registered_name: '', name_match_score: 140 } }))).toMatchObject({ accountStatus: 'invalid', registeredName: null, nameMatchScore: 100 });
    for (const bad of [null, 'x', { id: 'pout_1', status: 'completed' }, { id: 'fav_1', status: 'weird' }]) expect(mapFavEntity(bad)).toBeNull();
  });
});

// ───────────────────────────────────────── the adapter against the RazorpayX stub ─────────────────────────────────────────
describe('RazorpayXFundAccountValidator · request shape (documented facts only)', () => {
  let stub: RazorpayXStub; let fav: RazorpayXFundAccountValidator;
  beforeAll(async () => {
    stub = await startRazorpayXStub();
    fav = new RazorpayXFundAccountValidator({ keyId: RZPX_KEY_ID, keySecret: RZPX_KEY_SECRET, sourceAccountNumber: RZPX_SOURCE_ACCOUNT, baseUrl: stub.url, timeoutMs: 2000 }, new ResilienceService(noMetrics));
  });
  afterAll(() => stub.close());

  it('POST /v1/fund_accounts/validations · Basic auth · account_number = OUR source account · fund_account.id · 100 paise · INR', async () => {
    const r = await fav.requestValidation({ fundAccountId: 'fa_SynPayee000001', amountPaise: 100, validationId: 'val-1', tenantId: 'ten-1' });
    expect(r).toMatchObject({ status: 'created', accountStatus: null, registeredName: null });
    expect(r.favId).toMatch(/^fav_/);
    const req = stub.requests.at(-1)!;
    expect([req.method, req.path]).toEqual(['POST', '/v1/fund_accounts/validations']);
    expect(req.headers.authorization).toBe('Basic ' + Buffer.from(`${RZPX_KEY_ID}:${RZPX_KEY_SECRET}`).toString('base64'));
    expect(req.body).toEqual({ account_number: RZPX_SOURCE_ACCOUNT, fund_account: { id: 'fa_SynPayee000001' }, amount: 100, currency: 'INR', notes: { kv_validation_id: 'val-1', kv_tenant_id: 'ten-1' } });
    expect(req.headers['x-payout-idempotency']).toBeUndefined();   // none is documented — idempotency is OUR row (account + day)
  });

  it('GET /v1/fund_accounts/validations/:id reads the completed result', async () => {
    const r = await fav.requestValidation({ fundAccountId: 'fa_SynPayee000002', amountPaise: 100, validationId: 'val-2', tenantId: 'ten-1' });
    stub.complete(r.favId, { accountStatus: 'active', registeredName: 'SYNTHETIC PAYEE', score: 88 });
    const got = await fav.fetchValidation(r.favId);
    expect(stub.requests.at(-1)).toMatchObject({ method: 'GET', path: `/v1/fund_accounts/validations/${r.favId}` });
    expect(got).toMatchObject({ status: 'completed', accountStatus: 'active', registeredName: 'SYNTHETIC PAYEE', nameMatchScore: 88 });
  });

  it('a 400 is definitive (no retry, one request); a 5xx is a typed vendor failure', async () => {
    const before = stub.requests.length;
    stub.nextPostStatus = 400;
    const e = await fav.requestValidation({ fundAccountId: 'fa_x', amountPaise: 100, validationId: 'v', tenantId: 't' }).catch((x) => x);
    expect(e).toBeInstanceOf(FundAccountValidationError);
    expect([e.code, e.details, e.definitive]).toEqual(['BANK_VALIDATION_VENDOR_FAILED', { reason: 'rejected_400' }, true]);
    expect(stub.requests.length - before).toBe(1);
    stub.nextPostStatus = 503;
    const e2 = await fav.requestValidation({ fundAccountId: 'fa_x', amountPaise: 100, validationId: 'v', tenantId: 't' }).catch((x) => x);
    expect(e2.details).toEqual({ reason: 'http_503' });
    expect(stub.requests.length - before).toBe(2);   // money: true → never retried
  });
});

// ───────────────────────────────────────── the webhook path ─────────────────────────────────────────
describe('the ₹1 check webhook · mapping, redaction, and the ONE signature check', () => {
  const body = (entity: unknown, event = 'fund_account.validation.completed') => ({ event, payload: { 'fund_account.validation': { entity } } });

  it('maps payload["fund_account.validation"].entity → applyWebhook; something else is ignored', async () => {
    const seen: FavResult[] = [];
    const d = favWebhookDelegate({ async applyWebhook(f: FavResult) { seen.push(f); return { outcome: 'applied', status: 'verified' }; } } as any);
    expect(await d(body(completed()))).toEqual({ validation: 'applied', status: 'verified' });
    expect(await d(body({ id: 'fav_Syn0000000009', status: 'failed', results: { account_status: '', registered_name: '' } }, 'fund_account.validation.failed'))).toEqual({ validation: 'applied', status: 'verified' });
    expect(seen.map((s) => [s.status, s.accountStatus])).toEqual([['completed', 'active'], ['failed', null]]);
    expect(await d({ event: 'fund_account.validation.completed', payload: {} })).toEqual({ ignored: true });
    expect([...FAV_WEBHOOK_EVENTS]).toEqual(['fund_account.validation.completed', 'fund_account.validation.failed']);
  });

  it('the inbound-webhook receipt never keeps the registered name or the bank account; other events are untouched', () => {
    const raw = JSON.stringify(body({ ...completed(), fund_account: { id: 'fa_1', bank_account: { name: 'ASHA DEVI', account_number: '000011112222' } } }));
    const red = redactRazorpayxForReceipt(raw);
    expect(red).not.toContain('ASHA DEVI');
    expect(red).not.toContain('000011112222');
    expect(JSON.parse(red).payload['fund_account.validation'].entity.results.registered_name).toBe('[redacted]');
    const payout = JSON.stringify({ event: 'payout.processed', payload: { payout: { entity: { id: 'pout_1' } } } });
    expect(redactRazorpayxForReceipt(payout)).toBe(payout);
  });

  it('MUTANT GUARD · a wrong signature is refused BEFORE identity sees anything; a right one is delegated', async () => {
    const reg = new RazorpayxEventRegistry();
    const got: unknown[] = [];
    reg.register('fund_account.validation.completed', async (b) => { got.push(b); return { ok: true, validation: 'applied' }; });
    const h = new RazorpayPayoutWebhookHandler({} as any, {} as any, noMetrics, {} as any, {} as any, {} as any, {} as any,
      { payments: { payoutWebhookSecret: RZPX_WEBHOOK_SECRET } } as any, reg);
    const raw = JSON.stringify(body(completed()));
    await expect(h.ingest(raw, hmacHexOf('not-the-secret', raw))).rejects.toThrow();
    await expect(h.ingest(raw, '')).rejects.toThrow();
    expect(got).toEqual([]);
    expect(await h.ingest(raw, hmacHexOf(RZPX_WEBHOOK_SECRET, raw))).toMatchObject({ ok: true, validation: 'applied' });
    expect(got).toHaveLength(1);
  });
});

// ───────────────────────────────────────── the service, with fakes ─────────────────────────────────────────
function svcWith(o: { flagOn?: boolean; kycName?: string | null; price?: number | null; cap?: number | null; providerCode?: string } = {}) {
  const ACC = 'acc-1', OWNER = 'owner-1';
  const rows = new Map<string, any>();
  const account = { id: ACC, userId: OWNER, accountKind: 'bank', vaultRef: 'fa_SynPayee000001', pennyVerifiedAt: null as Date | null, pennyNameResult: null as string | null, createdBy: OWNER };
  const writes: any[] = [], audits: any[] = [], outbox: any[] = [];
  const calls: string[] = [];
  const results = new Map<string, FavResult>();
  let n = 0;
  const validator = {
    providerCode: o.providerCode ?? 'razorpayx',
    async requestValidation() { calls.push('request'); const id = `fav_Syn${String(++n).padStart(10, '0')}`; return { favId: id, status: 'created', accountStatus: null, registeredName: null, nameMatchScore: null, utr: null, failureReason: null } as FavResult; },
    async fetchValidation(id: string) { calls.push('fetch'); return results.get(id)!; },
  };
  const repo = {
    async accountForUpdate() { return account; },
    async forDay(_tx: any, _t: string, _a: string, day: string) { return [...rows.values()].find((r) => r.budgetDay === day) ?? null; },
    async insertRequested(_tx: any, v: any) {
      if ([...rows.values()].some((r) => r.budgetDay === v.budgetDay)) return false;
      rows.set(v.id, { ...v, status: 'requested', version: 0, providerRef: null, userId: v.userId }); return true;
    },
    async getForUpdate(_tx: any, _t: string, id: string) { const r = rows.get(id); return r ? { ...r } : null; },
    async get(_tx: any, _t: string, id: string) { const r = rows.get(id); return r ? { ...r } : null; },
    async latestForAccount() { return [...rows.values()].at(-1) ?? null; },
    async update(_tx: any, v: any) {
      const r = rows.get(v.id); if (!r || r.version !== v.version) return false;
      writes.push(v);
      Object.assign(r, Object.fromEntries(Object.entries(v).filter(([, x]) => x !== undefined)), { version: r.version + 1 }); return true;
    },
    async writeAccountResult(_tx: any, _id: string, v: any) { account.pennyNameResult = v.nameResult; account.pennyVerifiedAt = v.verified ? new Date() : null; writes.push(v); },
    async contextForProviderRef(_tx: any, _c: string, ref: string) { const r = [...rows.values()].find((x) => x.providerRef === ref); return r ? { tenantId: 't', validationId: r.id } : null; },
    async setting(_tx: any, k: string) { return k === 'kyc.budget_timezone' ? 'Asia/Kolkata' : k === 'kyc.bank_name_match_rule' ? 'exact_token_set' : null; },
  };
  const spend = { async reserveSpend(_t: string, _c: string, paid: boolean) {
    const d = spendDecision({ capPaise: o.cap ?? null, pricePaise: o.price ?? null }, 0, paid);
    if (d.kind === 'refuse') throw new KycSpendRefusedError(d.reason);
    return { paise: d.paise };
  } };
  const svc = new BankValidationService(
    { async run(_t: string, fn: (tx: any) => any) { return fn({}); } } as any,
    { async write(_tx: any, e: any) { outbox.push(e); } } as any,
    validator as any, spend as any,
    { async write(_tx: any, e: any) { audits.push(e); } } as any,
    repo as any,
    { async fullNameTx() { return o.kycName === undefined ? 'Asha Devi' : o.kycName; } } as any,
    { async isEnabled() { return o.flagOn ?? true; } } as any,
  );
  return { svc, ACC, OWNER, rows, account, writes, audits, outbox, calls, results, validator };
}
const done = (favId: string, name: string, acct: 'active' | 'invalid' = 'active', score = 50): FavResult =>
  ({ favId, status: 'completed', accountStatus: acct, registeredName: name, nameMatchScore: score, utr: 'SYNUTR1', failureReason: null });
const AT = new Date('2026-12-05T06:00:00Z');

describe('BankValidationService (fakes)', () => {
  it('idempotent by OUR key (account + IST day): a repeat the same day makes no second vendor call; the next day may', async () => {
    const b = svcWith({ price: 100, cap: 10_000 });
    const v1 = await b.svc.request('t', b.OWNER, b.ACC, AT);
    const v2 = await b.svc.request('t', b.OWNER, b.ACC, new Date('2026-12-05T18:00:00Z'));   // 23:30 IST, same budget day
    expect(b.calls).toEqual(['request']);
    expect([v1.status, v2.status, v2.validationId]).toEqual(['created', 'created', v1.validationId]);
    expect(v1.gate).toEqual({ verified: false, code: 'BANK_NOT_VERIFIED', reason: 'in_progress' });
    await b.svc.request('t', b.OWNER, b.ACC, new Date('2026-12-05T19:00:00Z'));               // 00:30 IST next day
    expect(b.calls).toEqual(['request', 'request']);
  });

  it('switch OFF → no vendor call, nothing written, the gate says BANK_NOT_VERIFIED · switched_off', async () => {
    const b = svcWith({ flagOn: false, price: 100, cap: 10_000 });
    const v = await b.svc.request('t', b.OWNER, b.ACC, AT);
    expect([b.calls, b.rows.size, v.gate]).toEqual([[], 0, { verified: false, code: 'BANK_NOT_VERIFIED', reason: 'switched_off' }]);
  });

  it('D-14 · the ₹1 is a platform cost: with no price set it is refused by name, nothing sent', async () => {
    const b = svcWith();
    await expect(b.svc.request('t', b.OWNER, b.ACC, AT)).rejects.toMatchObject({ code: 'KYC_PRICE_UNSET' });
    expect([b.calls, b.rows.size]).toEqual([[], 0]);
  });

  it('completed · active · our name rule passes → verified; penny + match on the account; the registered name stored NOWHERE', async () => {
    const b = svcWith({ price: 100, cap: 10_000, kycName: 'Asha Devi' });
    const v = await b.svc.request('t', b.OWNER, b.ACC, AT);
    const ref = b.rows.get(v.validationId!)!.providerRef;
    expect(await b.svc.applyWebhook(done(ref, 'DEVI ASHA', 'active', 12))).toEqual({ outcome: 'applied', status: 'verified' });
    expect([b.account.pennyNameResult, b.account.pennyVerifiedAt !== null]).toEqual(['match', true]);
    expect(JSON.stringify({ w: b.writes, a: b.audits, o: b.outbox, r: [...b.rows.values()] })).not.toMatch(/DEVI ASHA/i);
    // a replay of the same webhook changes nothing
    expect(await b.svc.applyWebhook(done(ref, 'DEVI ASHA'))).toEqual({ outcome: 'unchanged', status: 'verified' });
    // an unknown fav is ignored (the tenant only ever comes from OUR row)
    expect(await b.svc.applyWebhook(done('fav_Unknown000001', 'X'))).toEqual({ outcome: 'ignored' });
  });

  it('MUTANT GUARD · a 100 score with a DIFFERENT name is a mismatch; failed / invalid never verify', async () => {
    const b = svcWith({ price: 100, cap: 10_000, kycName: 'Asha Devi' });
    const v = await b.svc.request('t', b.OWNER, b.ACC, AT);
    const ref = b.rows.get(v.validationId!)!.providerRef;
    expect(await b.svc.applyWebhook(done(ref, 'SOMEONE ELSE', 'active', 100))).toMatchObject({ status: 'name_mismatch' });
    expect([b.account.pennyNameResult, b.account.pennyVerifiedAt]).toEqual(['mismatch', null]);
    for (const [fav, want] of [[{ ...done('', 'Asha Devi'), status: 'failed', failureReason: 'x' }, 'failed'], [done('', 'Asha Devi', 'invalid'), 'invalid']] as const) {
      const c = svcWith({ price: 100, cap: 10_000 });
      const cv = await c.svc.request('t', c.OWNER, c.ACC, AT);
      const cref = c.rows.get(cv.validationId!)!.providerRef;
      expect(await c.svc.applyWebhook({ ...(fav as FavResult), favId: cref })).toMatchObject({ status: want });
      expect(c.account.pennyVerifiedAt).toBeNull();
    }
  });

  it('a name mismatch is decided by a SECOND person: the owner and the requester are refused; a third person with a note may approve', async () => {
    const b = svcWith({ price: 100, cap: 10_000, kycName: 'Asha Devi' });
    const v = await b.svc.request('t', b.OWNER, b.ACC, AT);
    const ref = b.rows.get(v.validationId!)!.providerRef;
    await b.svc.applyWebhook(done(ref, 'A DEVI'));
    const note = 'Passbook seen at the counter, initial A is Asha';
    const e = await b.svc.review('t', { userId: b.OWNER, canReview: true }, v.validationId!, 'approve', note).catch((x) => x);
    expect(e).toBeInstanceOf(BankValidationReviewRefusedError);
    expect(e.details).toEqual({ refusals: ['OWN_ACCOUNT', 'MAKER_IS_CHECKER'] });
    const after = await b.svc.review('t', { userId: 'desk-2', canReview: true }, v.validationId!, 'approve', note);
    expect(after).toMatchObject({ status: 'manual_approved', gate: { verified: true, code: 'BANK_VERIFIED' } });
    expect(b.writes.find((w) => w.status === 'manual_approved')).toMatchObject({ reviewedBy: 'desk-2' });
  });

  it('a vendor outage degrades: the check is `failed` by reason, nothing is thrown at the person', async () => {
    const b = svcWith({ price: 100, cap: 10_000 });
    b.validator.requestValidation = async () => { throw new FundAccountValidationError('http_503'); };
    const v = await b.svc.request('t', b.OWNER, b.ACC, AT);
    expect([v.status, v.gate.reason]).toEqual(['failed', 'failed']);
    expect(b.writes.find((w) => w.status === 'failed')).toMatchObject({ failureReason: 'http_503' });
  });

  it('the poll fallback fetches a stuck check by id and applies it through the same machine', async () => {
    const b = svcWith({ price: 100, cap: 10_000 });
    const v = await b.svc.request('t', b.OWNER, b.ACC, AT);
    const ref = b.rows.get(v.validationId!)!.providerRef;
    b.results.set(ref, done(ref, 'Asha Devi'));
    (b.svc as any).repo.stuckCreated = async () => [b.rows.get(v.validationId!)];
    expect(await b.svc.pollTenant('t')).toEqual({ checked: 1, applied: 1, failed: 0 });
    expect(b.account.pennyNameResult).toBe('match');
  });
});
