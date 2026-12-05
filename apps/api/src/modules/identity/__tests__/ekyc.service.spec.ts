// EkycService unit tests — PC-56 KYC-1b (E-1): the DigiLocker-shaped flow (start → redirect → callback HINT → the server's own fetch),
// the synchronous PAN / GSTIN checks, and the KYC-1a gates around the provider (kept, each refused by name before any provider call).
// Uses the REAL SandboxEkycProvider + an in-memory session store; UoW just runs the callback with a fake tx.
//
// The KYC-1a OTP cases (start(idNumber) → verify(otp), wrong OTP, the attempt cap) are retired with the OTP route itself (founder D-6:
// no Aadhaar number or OTP passes through the app). Their guarantees are carried here onto the new shape: anti-IDOR on complete,
// nothing verified by a failed / declined check, no raw id persisted, the switch and the consent re-checked before the second
// provider call, and the name verdict fail-closed.
import { createHash } from 'crypto';
import { EkycService } from '../services/ekyc.service';
import { SandboxEkycProvider, SANDBOX_LAST4 } from '../gateway/sandbox-ekyc.provider';
import { EkycSession } from '../domain/ekyc-session.entity';
import {
  InvalidGovIdError, EkycSessionNotFoundError, EkycNotOfferedError, EkycConsentRequiredError, EkycDailyLimitError, KycSpendRefusedError,
  EkycFlowRetiredError, IdentityCallbackRefusedError, GstinChecksumError,
} from '../domain/identity.errors';
import { NotOfferedEkycProvider } from '../gateway/not-offered-ekyc.provider';
import { startAllowed, spendDecision } from '../domain/kyc-spend';
import { pickIdentityResult, type EkycProvider, type IdentityResult } from '../gateway/ekyc-provider.port';

const TENANT = '11111111-1111-1111-1111-111111111111';
const USER = '22222222-2222-2222-2222-222222222222';
const OTHER = '33333333-3333-3333-3333-333333333333';
const CONSENT = '55555555-5555-5555-5555-555555555555';
const GSTIN_OK = '24ABCDE1234F1Z6';     // synthetic; its mod-36 check character is right
const GSTIN_BAD = '24ABCDE1234F1Z7';    // same, last character wrong

interface BuildOpts { flagOn?: boolean; consent?: 'granted' | 'withdrawn' | 'none'; fullName?: string | null; provider?: EkycProvider; maxStarts?: number; price?: number | null; cap?: number | null }
function build(o: BuildOpts = {}) {
  const provider = o.provider ?? new SandboxEkycProvider();
  const providerCalls: string[] = [];
  const startInputs: any[] = [];
  const wrapped: EkycProvider = {
    providerCode: provider.providerCode, offered: provider.offered, paid: provider.paid, notOfferedReason: (provider as EkycProvider).notOfferedReason,
    startIdentityCheck: (i) => { providerCalls.push('start'); startInputs.push(i); return provider.startIdentityCheck(i); },
    verifyCallback: (i) => { providerCalls.push('verifyCallback'); return provider.verifyCallback(i); },
    fetchResult: (r) => { providerCalls.push('fetch'); return provider.fetchResult(r); },
    verifyPan: (i) => { providerCalls.push('pan'); return provider.verifyPan(i); },
    verifyGstin: (i) => { providerCalls.push('gstin'); return provider.verifyGstin(i); },
  };
  const flags = { flagOn: o.flagOn ?? true, async isEnabled(key: string) { return key === 'kyc_ekyc' ? this.flagOn : true; } };
  const consentState = { v: o.consent ?? 'granted' };
  const consents = { async latestDecisionTx() { return consentState.v === 'none' ? null : { id: CONSENT, granted: consentState.v === 'granted' }; } };
  const startsByUser = new Map<string, number>();
  const spent: string[] = [];
  const spend = {
    async reserveStart(_t: string, u: string) {
      const n = startsByUser.get(u) ?? 0;
      if (!startAllowed(n, o.maxStarts ?? 3)) throw new EkycDailyLimitError(o.maxStarts ?? 3);
      startsByUser.set(u, n + 1);
    },
    async reserveSpend(_t: string, c: string, paid: boolean) {
      const d = spendDecision({ capPaise: o.cap ?? null, pricePaise: o.price ?? null }, 0, paid);
      if (d.kind === 'refuse') throw new KycSpendRefusedError(d.reason);
      spent.push(c);
      return { paise: d.paise };
    },
  };
  const store = new Map<string, EkycSession>();
  const own = (s: EkycSession | undefined, t: string) => (s && s.toProps().tenantId === t ? s : null);
  const sessions = {
    async findOpen(_tx: any, _t: string, u: string, d: string) {
      for (const s of store.values()) { const p = s.toProps(); if (p.userId === u && p.docType === d && s.isOpen()) return s; }
      return null;
    },
    async getOwnedForUpdate(_tx: any, t: string, id: string, u: string) { const s = own(store.get(id), t); return s && s.userId === u ? s : null; },
    async getForUpdate(_tx: any, t: string, id: string) { return own(store.get(id), t); },
    async contextForProviderRef(_tx: any, code: string, ref: string) {
      for (const s of store.values()) { const p = s.toProps(); if (p.providerCode === code && p.providerRef === ref && p.flow === 'digilocker') return { tenantId: p.tenantId, sessionId: p.id }; }
      return null;
    },
    async setting() { return 'exact_token_set'; },
    async insert(_tx: any, s: EkycSession) { store.set(s.id, s); },
    async update(_tx: any, s: EkycSession) { store.set(s.id, s); },
    async listForUser() { return [...store.values()]; },
  };
  const vaultRefs: any[] = [];
  const users = {
    async fullNameTx() { return o.fullName === undefined ? 'Test User' : o.fullName; },
    async setVaultRef(_tx: any, _id: string, v: any) { vaultRefs.push(v); },
  };
  const kycInserts: any[] = [];
  const kyc = {
    async resolveDocTypeId() { return '44444444-4444-4444-4444-444444444444'; },
    async insert(_tx: any, d: any) { kycInserts.push(d.toProps()); },
    async insertDecision() { return 'dec'; },
    async openSubmission() { return null; },
    async personDocFacts() { return kycInserts.map((d) => ({ docTypeCode: d.docTypeCode, status: d.status, roleCode: null, validUntil: d.validUntil, decidedAt: '2026-10-04T00:00:00.000000Z' })); },
    async roleMap() { return new Map([['aadhaar', ['worker']], ['pan', ['vyapari']], ['gst_cert', ['vyapari']]]); },
    async today() { return '2026-10-04'; },
  };
  const roleWrites: Array<[string, string]> = [];
  const utr = {
    async roleFacts() { return [{ roleCode: 'worker', kycStatus: 'none', isActive: true }, { roleCode: 'farmer', kycStatus: 'pending', isActive: true }]; },
    async setRoleKycStatus(_tx: any, _t: string, _u: string, role: string, s: string) { roleWrites.push([role, s]); return 1; },
  };
  const audits: any[] = [];
  const audit = { async write(_tx: any, e: any) { audits.push(e); } };
  const outboxed: any[] = [];
  const outbox = { async write(_tx: any, e: any) { outboxed.push(e); } };
  const uow = { async run(_t: string, fn: (tx: any) => Promise<any>) { return fn({}); } };

  const svc = new EkycService(
    uow as any, outbox as any, wrapped, audit as any,
    sessions as any, users as any, kyc as any, utr as any,
    flags as any, consents as any, spend as any,
  );
  return { svc, store, vaultRefs, kycInserts, roleWrites, audits, outboxed, providerCalls, startInputs, flags, consentState, startsByUser, spent, provider };
}

/** A provider that answers the fetch with whatever the test says (sandbox for everything else). */
function scripted(answer: () => IdentityResult): EkycProvider {
  const sb = new SandboxEkycProvider();
  return {
    providerCode: 'sandbox', offered: true, paid: false,
    startIdentityCheck: (i) => sb.startIdentityCheck(i), verifyCallback: (i) => sb.verifyCallback(i),
    fetchResult: async () => answer(), verifyPan: (i) => sb.verifyPan(i), verifyGstin: (i) => sb.verifyGstin(i),
  };
}
const refOf = (b: ReturnType<typeof build>, id: string) => b.store.get(id)!.providerRef;
const signed = (body: string) => ({ rawBody: body, headers: { 'x-sandbox-signature': new SandboxEkycProvider().signCallback(body) } });

describe('EkycService · DigiLocker shape (KYC-1b E-1)', () => {
  it('start → redirected with the vendor URL; no Aadhaar number anywhere; only the HASH of the state nonce is stored', async () => {
    const b = build();
    const started = await b.svc.start(TENANT, USER, { docType: 'aadhaar' });
    expect([started.status, started.docType, started.maskedId]).toEqual(['redirected', 'aadhaar', null]);
    expect(started.redirectUrl).toMatch(/^https:\/\/sandbox\.invalid\/digilocker\?/);
    const p = b.store.get(started.id)!.toProps();
    expect([p.flow, p.status, p.consentId, p.last4, p.maskedId]).toEqual(['digilocker', 'redirected', CONSENT, null, null]);
    const nonce = b.startInputs[0].state as string;
    expect(p.stateHash).toBe(createHash('sha256').update(nonce).digest('hex'));
    expect(JSON.stringify(p)).not.toContain(nonce);
    expect(b.startInputs[0].subject).toEqual({ reference: started.id, fullName: 'Test User' });
    expect(b.spent).toEqual(['aadhaar_digilocker']);
  });

  it('the callback is a HINT: a signed callback alone verifies nothing — a vendor still saying "pending" leaves it callback_received', async () => {
    const b = build({ provider: scripted(() => pickIdentityResult({ status: 'pending', docType: 'aadhaar_digilocker' })) });
    const started = await b.svc.start(TENANT, USER, { docType: 'aadhaar' });
    // the callback body even CLAIMS a verdict — it is ignored by construction
    const cb = signed(JSON.stringify({ session_ref: refOf(b, started.id), status: 'verified', last4: '9999' }));
    const out = await b.svc.callback('sandbox', cb.rawBody, cb.headers);
    expect(out).toEqual({ ok: true, status: 'callback_received' });
    expect(b.store.get(started.id)!.status).toBe('callback_received');
    expect([b.vaultRefs, b.kycInserts]).toEqual([[], []]);
    expect(b.providerCalls).toEqual(['start', 'verifyCallback', 'fetch']);
  });

  it('a callback with a wrong signature is refused (403) and changes nothing; an unknown session ref is 404', async () => {
    const b = build();
    const started = await b.svc.start(TENANT, USER, { docType: 'aadhaar' });
    const body = JSON.stringify({ session_ref: refOf(b, started.id) });
    const e = await b.svc.callback('sandbox', body, { 'x-sandbox-signature': 'ab'.repeat(32) }).catch((x) => x);
    expect(e).toBeInstanceOf(IdentityCallbackRefusedError);
    expect([e.code, e.httpStatus, e.details]).toEqual(['IDENTITY_CALLBACK_REFUSED', 403, { reason: 'signature' }]);
    expect(b.store.get(started.id)!.status).toBe('redirected');
    const u = signed(JSON.stringify({ session_ref: 'sbx_nobody' }));
    const e2 = await b.svc.callback('sandbox', u.rawBody, u.headers).catch((x) => x);
    expect([e2.code, e2.httpStatus]).toEqual(['IDENTITY_CALLBACK_REFUSED', 404]);
    const e3 = await b.svc.callback('karza', body, {}).catch((x) => x);
    expect(e3.httpStatus).toBe(404);
  });

  it('signed callback → the SERVER fetches → verified: vault ref + last-4 + masked display only; the name on record goes nowhere', async () => {
    const b = build({ fullName: 'Asha Synthetic Devi' });
    const started = await b.svc.start(TENANT, USER, { docType: 'aadhaar' });
    const s = signed(JSON.stringify({ session_ref: refOf(b, started.id) }));
    expect(await b.svc.callback('sandbox', s.rawBody, s.headers)).toEqual({ ok: true, status: 'verified' });
    const p = b.store.get(started.id)!.toProps();
    expect([p.status, p.last4, p.maskedId, p.nameMatch]).toEqual(['verified', SANDBOX_LAST4, `XXXXXXXX${SANDBOX_LAST4}`, true]);
    expect(b.vaultRefs).toEqual([{ aadhaarVaultRef: `sandbox:${refOf(b, started.id)}`, aadhaarLast4: SANDBOX_LAST4 }]);
    expect(b.kycInserts[0]).toMatchObject({ status: 'verified', mediaId: null, verifyMethod: 'ekyc:sandbox', reviewedBy: null, docTypeCode: 'aadhaar' });
    expect(b.roleWrites).toEqual([['worker', 'verified']]);
    // the name on record (here the sandbox echoes the name on file) is stored, audited and evented NOWHERE
    expect(JSON.stringify({ p, audits: b.audits, outbox: b.outboxed, kyc: b.kycInserts })).not.toContain('Asha');
    // a second, late callback / complete is a no-op
    expect(await b.svc.complete(TENANT, USER, started.id)).toMatchObject({ status: 'verified' });
    expect(b.providerCalls.filter((c) => c === 'fetch')).toHaveLength(1);
  });

  it('complete (the app, back from DigiLocker) runs the same server fetch; a declined check fails and verifies nothing', async () => {
    const b = build();
    const started = await b.svc.start(TENANT, USER, { docType: 'aadhaar' });
    (b.provider as SandboxEkycProvider).failNext(refOf(b, started.id));
    const v = await b.svc.complete(TENANT, USER, started.id);
    expect([v.status, v.failureReason]).toEqual(['failed', 'declined']);
    expect([b.vaultRefs, b.kycInserts]).toEqual([[], []]);
  });

  it('anti-IDOR: another person cannot complete someone else\'s session (404), and nothing is fetched', async () => {
    const b = build();
    const started = await b.svc.start(TENANT, USER, { docType: 'aadhaar' });
    await expect(b.svc.complete(TENANT, OTHER, started.id)).rejects.toBeInstanceOf(EkycSessionNotFoundError);
    expect(b.providerCalls).toEqual(['start']);
  });

  it('OUR name rule decides — a vendor saying nameMatch:true about a DIFFERENT name files the document for the desk', async () => {
    const b = build({ fullName: 'Ravi Synthetic Patel', provider: scripted(() => pickIdentityResult({ status: 'verified', docType: 'aadhaar_digilocker', last4: '4321', nameOnRecord: 'Someone Else Entirely', nameMatch: true })) });
    const started = await b.svc.start(TENANT, USER, { docType: 'aadhaar' });
    const v = await b.svc.complete(TENANT, USER, started.id);
    expect([v.status, v.nameMatch]).toEqual(['verified', false]);
    expect(b.kycInserts[0].status).toBe('pending');
    expect(b.roleWrites).toEqual([['worker', 'pending']]);
  });

  it('fail closed: a vendor with NO name on record (only its own boolean) is not a match', async () => {
    const b = build({ provider: scripted(() => pickIdentityResult({ status: 'verified', docType: 'aadhaar_digilocker', last4: '4321', nameMatch: true })) });
    const started = await b.svc.start(TENANT, USER, { docType: 'aadhaar' });
    await b.svc.complete(TENANT, USER, started.id);
    expect(b.kycInserts[0].status).toBe('pending');
  });

  it('E-7 · no name on file → not a match → the document is filed PENDING for the desk, nothing verified', async () => {
    const b = build({ fullName: null });
    const started = await b.svc.start(TENANT, USER, { docType: 'aadhaar' });
    await b.svc.complete(TENANT, USER, started.id);
    expect(b.kycInserts[0].status).toBe('pending');
    expect(b.roleWrites).toEqual([['worker', 'pending']]);
  });

  it('the old OTP route is retired by name (410 EKYC_FLOW_RETIRED) and calls nothing', async () => {
    const b = build();
    const e = await b.svc.verify().catch((x) => x);
    expect(e).toBeInstanceOf(EkycFlowRetiredError);
    expect([e.code, e.httpStatus]).toEqual(['EKYC_FLOW_RETIRED', 410]);
    expect(b.providerCalls).toEqual([]);
  });
});

describe('EkycService · PAN / GSTIN synchronous checks', () => {
  it('PAN: masked + last-4 only, vault ref by the vendor reference, verified when OUR rule passes', async () => {
    const b = build();
    const v = await b.svc.verifyPan(TENANT, USER, { pan: 'abcde1234f' });
    expect([v.status, v.docType, v.maskedId, v.nameMatch]).toEqual(['verified', 'pan', 'AXXXX1234F', true]);
    const p = b.store.get(v.id)!.toProps();
    expect([p.flow, p.last4]).toEqual(['sync', '234F']);
    expect(JSON.stringify(p)).not.toContain('ABCDE1234F');
    expect(b.vaultRefs[0].panVaultRef).toMatch(/^sandbox:sbx_pan_/);
    expect(b.spent).toEqual(['pan']);
  });

  it('a malformed PAN is refused before it is counted or sent', async () => {
    const b = build();
    await expect(b.svc.verifyPan(TENANT, USER, { pan: 'ABCDE12345' })).rejects.toBeInstanceOf(InvalidGovIdError);
    expect([b.startsByUser.size, b.providerCalls]).toEqual([0, []]);
  });

  it('GSTIN: the mod-36 check character is checked locally — a wrong one is GSTIN_CHECKSUM_INVALID, not counted, nothing sent', async () => {
    const b = build();
    const e = await b.svc.verifyGstin(TENANT, USER, { gstin: GSTIN_BAD }).catch((x) => x);
    expect(e).toBeInstanceOf(GstinChecksumError);
    expect([e.code, e.httpStatus]).toEqual(['GSTIN_CHECKSUM_INVALID', 422]);
    expect([b.startsByUser.size, b.providerCalls, b.store.size]).toEqual([0, [], 0]);
    await expect(b.svc.verifyGstin(TENANT, USER, { gstin: 'NOT-A-GSTIN-AT-ALL' })).rejects.toBeInstanceOf(InvalidGovIdError);
  });

  it('GSTIN: a valid one is checked once, filed as gst_cert (masked), and — the sandbox giving no legal name — goes to the desk', async () => {
    const b = build();
    const v = await b.svc.verifyGstin(TENANT, USER, { gstin: GSTIN_OK.toLowerCase() });
    expect([v.status, v.docType, v.maskedId]).toEqual(['verified', 'gstin', '24XXXXXXXXXF1Z6']);
    expect(b.kycInserts[0]).toMatchObject({ docTypeCode: 'gst_cert', status: 'pending' });
    expect(b.providerCalls).toEqual(['gstin']);
    expect(JSON.stringify(b.store.get(v.id)!.toProps())).not.toContain(GSTIN_OK);
  });
});

describe('EkycService · KYC-1a gates (kept)', () => {
  it('no provider configured → EKYC_NOT_OFFERED (no_provider); nothing called, written or counted', async () => {
    const b = build({ provider: new NotOfferedEkycProvider() });
    const e = await b.svc.start(TENANT, USER, { docType: 'aadhaar' }).catch((x) => x);
    expect(e).toBeInstanceOf(EkycNotOfferedError);
    expect([e.code, e.httpStatus, e.details]).toEqual(['EKYC_NOT_OFFERED', 503, { reason: 'no_provider' }]);
    expect([b.providerCalls, b.store.size, b.audits.length, b.outboxed.length, b.startsByUser.size]).toEqual([[], 0, 0, 0, 0]);
    await expect(b.svc.complete(TENANT, USER, CONSENT)).rejects.toBeInstanceOf(EkycNotOfferedError);
    await expect(b.svc.verifyPan(TENANT, USER, { pan: 'ABCDE1234F' })).rejects.toBeInstanceOf(EkycNotOfferedError);
  });

  it('a production vendor kind awaiting its contract (karza) → EKYC_NOT_OFFERED (awaiting_contract), nothing called', async () => {
    const b = build({ provider: new NotOfferedEkycProvider('awaiting_contract', 'karza') });
    const e = await b.svc.start(TENANT, USER, { docType: 'aadhaar' }).catch((x) => x);
    expect([e.code, e.details]).toEqual(['EKYC_NOT_OFFERED', { reason: 'awaiting_contract' }]);
    expect([b.providerCalls, b.startsByUser.size]).toEqual([[], 0]);
  });

  it('the founder\'s switch kyc_ekyc OFF → EKYC_NOT_OFFERED (switched_off), even with a working provider', async () => {
    const b = build({ flagOn: false });
    const e = await b.svc.start(TENANT, USER, { docType: 'aadhaar' }).catch((x) => x);
    expect([e.code, e.details]).toEqual(['EKYC_NOT_OFFERED', { reason: 'switched_off' }]);
    expect([b.providerCalls, b.store.size]).toEqual([[], 0]);
  });

  it('switching kyc_ekyc OFF mid-session stops the fetch (complete refused; a callback records the hint but fetches nothing)', async () => {
    const b = build();
    const started = await b.svc.start(TENANT, USER, { docType: 'aadhaar' });
    b.flags.flagOn = false;
    await expect(b.svc.complete(TENANT, USER, started.id)).rejects.toBeInstanceOf(EkycNotOfferedError);
    const s = signed(JSON.stringify({ session_ref: refOf(b, started.id) }));
    expect(await b.svc.callback('sandbox', s.rawBody, s.headers)).toEqual({ ok: true, status: 'callback_received' });
    expect(b.providerCalls).toEqual(['start', 'verifyCallback']);
  });

  it('no consent, or a withdrawn one → EKYC_CONSENT_REQUIRED before the provider; with consent the session names it', async () => {
    for (const c of ['none', 'withdrawn'] as const) {
      const b = build({ consent: c });
      const e = await b.svc.start(TENANT, USER, { docType: 'aadhaar' }).catch((x) => x);
      expect(e).toBeInstanceOf(EkycConsentRequiredError);
      expect([e.code, e.httpStatus, b.providerCalls, b.store.size]).toEqual(['EKYC_CONSENT_REQUIRED', 403, [], 0]);
    }
    const ok = build();
    const started = await ok.svc.start(TENANT, USER, { docType: 'aadhaar' });
    expect(ok.store.get(started.id)!.toProps().consentId).toBe(CONSENT);
    expect(ok.audits[0].newValue).toMatchObject({ provider: 'sandbox', consentId: CONSENT });
  });

  it('a consent withdrawn between start and complete stops the fetch', async () => {
    const b = build();
    const started = await b.svc.start(TENANT, USER, { docType: 'aadhaar' });
    b.consentState.v = 'withdrawn';
    await expect(b.svc.complete(TENANT, USER, started.id)).rejects.toBeInstanceOf(EkycConsentRequiredError);
    expect(b.providerCalls).toEqual(['start']);
  });

  it('the provider is given the name ON FILE, never a client value', async () => {
    const b = build({ fullName: 'Name On File' });
    await b.svc.start(TENANT, USER, { docType: 'aadhaar', fullName: 'Typed By Client' } as any);
    expect(b.startInputs[0].subject.fullName).toBe('Name On File');
  });

  it('the 4th check in a day → EKYC_DAILY_LIMIT (429), the provider is not called a 4th time', async () => {
    const b = build();
    for (let i = 0; i < 3; i++) await b.svc.verifyPan(TENANT, USER, { pan: 'ABCDE1234F' });
    const e = await b.svc.verifyPan(TENANT, USER, { pan: 'ABCDE1234F' }).catch((x) => x);
    expect([e.code, e.httpStatus, e.details]).toEqual(['EKYC_DAILY_LIMIT', 429, { limit: 3 }]);
    expect(b.providerCalls).toEqual(['pan', 'pan', 'pan']);
  });

  it('D-2 · a PAID provider with no price set → KYC_PRICE_UNSET, by name, before the call; a price but no cap → KYC_CAP_UNSET', async () => {
    const paid: EkycProvider = { providerCode: 'vendor_stub', offered: true, paid: true,
      async startIdentityCheck() { throw new Error('must not be called'); }, verifyCallback() { throw new Error('must not be called'); },
      async fetchResult() { throw new Error('must not be called'); }, async verifyPan() { throw new Error('must not be called'); },
      async verifyGstin() { throw new Error('must not be called'); } };
    const e = await build({ provider: paid }).svc.start(TENANT, USER, { docType: 'aadhaar' }).catch((x) => x);
    expect([e.code, e.details]).toEqual(['KYC_PRICE_UNSET', { reason: 'kyc_price_unset' }]);
    const e2 = await build({ provider: paid, price: 500 }).svc.start(TENANT, USER, { docType: 'aadhaar' }).catch((x) => x);
    expect(e2.code).toBe('KYC_CAP_UNSET');
  });
});
