// EkycService unit tests — start→verify happy path (sandbox), wrong-OTP, attempt-cap lock, and anti-IDOR.
// Uses the REAL SandboxEkycProvider + an in-memory session store; UoW just runs the callback with a fake tx.
import { EkycService } from '../services/ekyc.service';
import { SandboxEkycProvider, SANDBOX_EKYC_OTP } from '../gateway/sandbox-ekyc.provider';
import { EkycSession } from '../domain/ekyc-session.entity';
import {
  InvalidGovIdError, EkycSessionNotFoundError, EkycVerificationFailedError, EkycTooManyAttemptsError,
  EkycNotOfferedError, EkycConsentRequiredError, EkycDailyLimitError, KycSpendRefusedError,
} from '../domain/identity.errors';
import { NotOfferedEkycProvider } from '../gateway/not-offered-ekyc.provider';
import { startAllowed, spendDecision } from '../domain/kyc-spend';
import type { EkycProvider } from '../gateway/ekyc-provider.port';

const TENANT = '11111111-1111-1111-1111-111111111111';
const USER = '22222222-2222-2222-2222-222222222222';
const OTHER = '33333333-3333-3333-3333-333333333333';
const VALID_AADHAAR = '999999990019';   // Verhoeff-valid

// PC-56 KYC-1a: the gates around the provider are fakes here — the switch, the consent record, the name on file, the daily counter.
interface BuildOpts { flagOn?: boolean; consent?: 'granted' | 'withdrawn' | 'none'; fullName?: string | null; provider?: EkycProvider; maxStarts?: number; price?: number | null; cap?: number | null }
function build(o: BuildOpts = {}) {
  const provider = o.provider ?? new SandboxEkycProvider();
  const providerCalls: string[] = [];
  const wrapped: EkycProvider = {
    providerCode: provider.providerCode, offered: provider.offered, paid: provider.paid,
    start: (i) => { providerCalls.push('start'); return provider.start(i); },
    verify: (i) => { providerCalls.push('verify'); return provider.verify(i); },
  };
  const flags = { flagOn: o.flagOn ?? true, async isEnabled(key: string) { return key === 'kyc_ekyc' ? this.flagOn : true; } };
  const consentState = { v: o.consent ?? 'granted' };
  const consents = { async latestDecisionTx() { return consentState.v === 'none' ? null : { id: '55555555-5555-5555-5555-555555555555', granted: consentState.v === 'granted' }; } };
  const startsByUser = new Map<string, number>();
  const spend = {
    async reserveStart(_t: string, u: string) {
      const n = startsByUser.get(u) ?? 0;
      if (!startAllowed(n, o.maxStarts ?? 3)) throw new EkycDailyLimitError(o.maxStarts ?? 3);
      startsByUser.set(u, n + 1);
    },
    async reserveSpend(_t: string, _c: string, paid: boolean) {
      const d = spendDecision({ capPaise: o.cap ?? null, pricePaise: o.price ?? null }, 0, paid);
      if (d.kind === 'refuse') throw new KycSpendRefusedError(d.reason);
      return { paise: d.paise };
    },
  };
  const store = new Map<string, EkycSession>();
  const sessions = {
    async findPending(_tx: any, _t: string, u: string, d: string) {
      for (const s of store.values()) { const p = s.toProps(); if (p.userId === u && p.docType === d && p.status === 'pending') return s; }
      return null;
    },
    async getOwnedForUpdate(_tx: any, t: string, id: string, u: string) {
      const s = store.get(id); if (!s) return null; const p = s.toProps();
      return p.tenantId === t && p.userId === u ? s : null;
    },
    async insert(_tx: any, s: EkycSession) { store.set(s.id, s); },
    async update(_tx: any, s: EkycSession) { store.set(s.id, s); },
    async listForUser() { return [...store.values()]; },
  };
  const vaultRefs: any[] = [];
  const users = {
    async fullNameTx() { return o.fullName === undefined ? 'Test User' : o.fullName; },
    async getForUpdate() { return { id: USER }; },
    async setVaultRef(_tx: any, _id: string, v: any) { vaultRefs.push(v); },
  };
  const kycInserts: any[] = [];
  // [PC-56 TENANT-9a] the eKYC writes through the role projector: the person's documents + 0180's map decide which roles move.
  const kyc = {
    async resolveDocTypeId() { return '44444444-4444-4444-4444-444444444444'; },
    async insert(_tx: any, d: any) { kycInserts.push(d.toProps()); },
    async insertDecision() { return 'dec'; },
    async openSubmission() { return null; },
    async personDocFacts() { return kycInserts.map((d) => ({ docTypeCode: d.docTypeCode, status: d.status, roleCode: null, validUntil: d.validUntil, decidedAt: '2026-10-04T00:00:00.000000Z' })); },
    async roleMap() { return new Map([['aadhaar', ['worker']], ['pan', ['vyapari']]]); },
    async today() { return '2026-10-04'; },
  };
  const kycStatuses: string[] = [];
  const roleWrites: Array<[string, string]> = [];
  const utr = {
    async roleFacts() { return [{ roleCode: 'worker', kycStatus: 'none', isActive: true }, { roleCode: 'farmer', kycStatus: 'pending', isActive: true }]; },
    async setRoleKycStatus(_tx: any, _t: string, _u: string, role: string, s: string) { kycStatuses.push(s); roleWrites.push([role, s]); return 1; },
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
  return { svc, store, vaultRefs, kycInserts, kycStatuses, roleWrites, audits, outboxed, providerCalls, flags, consentState, startsByUser };
}

describe('EkycService', () => {
  it('rejects a malformed id before ever calling the provider', async () => {
    const { svc } = build();
    await expect(svc.start(TENANT, USER, { docType: 'aadhaar', idNumber: '123' })).rejects.toBeInstanceOf(InvalidGovIdError);
  });

  it('start → verify(123456) sets the user vault ref + last-4, writes a verified KYC doc, never stores the raw id', async () => {
    const { svc, store, vaultRefs, kycInserts, kycStatuses, roleWrites } = build();
    const started = await svc.start(TENANT, USER, { docType: 'aadhaar', idNumber: VALID_AADHAAR });
    expect(started.maskedId).toBe('XXXXXXXX0019');
    expect(started.otpRequired).toBe(true);

    // the persisted session must NOT contain the raw id anywhere
    const persisted = JSON.stringify(store.get(started.id)!.toProps());
    expect(persisted).not.toContain(VALID_AADHAAR);
    expect(persisted).toContain('XXXXXXXX0019');

    const res = await svc.verify(TENANT, USER, { sessionId: started.id, otp: SANDBOX_EKYC_OTP });
    expect(res.status).toBe('verified');
    expect(vaultRefs[0].aadhaarVaultRef).toMatch(/^vault_/);
    expect(vaultRefs[0].aadhaarLast4).toBe('0019');
    expect(kycInserts[0].status).toBe('verified');
    expect(kycInserts[0].mediaId).toBeNull();
    expect(kycInserts[0].verifyMethod).toBe('ekyc:sandbox');
    expect(kycStatuses).toContain('verified');
    // F-1: the Aadhaar verified the WORKER (the role it evidences) and left the FARMER exactly as it was.
    expect(roleWrites).toEqual([['worker', 'verified']]);
    expect(kycInserts[0].reviewedBy).toBeNull();
    // no raw id leaked into the vault ref / KYC doc
    expect(JSON.stringify({ vaultRefs, kycInserts })).not.toContain(VALID_AADHAAR);
  });

  it('a wrong OTP fails (422) and does not verify', async () => {
    const { svc, vaultRefs } = build();
    const started = await svc.start(TENANT, USER, { docType: 'aadhaar', idNumber: VALID_AADHAAR });
    await expect(svc.verify(TENANT, USER, { sessionId: started.id, otp: '000000' })).rejects.toBeInstanceOf(EkycVerificationFailedError);
    expect(vaultRefs).toHaveLength(0);
  });

  it('locks the session after the attempt cap (429)', async () => {
    const { svc } = build();
    const started = await svc.start(TENANT, USER, { docType: 'aadhaar', idNumber: VALID_AADHAAR });
    await expect(svc.verify(TENANT, USER, { sessionId: started.id, otp: '000000' })).rejects.toBeInstanceOf(EkycVerificationFailedError);
    await expect(svc.verify(TENANT, USER, { sessionId: started.id, otp: '000000' })).rejects.toBeInstanceOf(EkycVerificationFailedError);
    // 3rd failure hits the cap → locked (429)
    await expect(svc.verify(TENANT, USER, { sessionId: started.id, otp: '000000' })).rejects.toBeInstanceOf(EkycTooManyAttemptsError);
    // subsequent attempts see a terminal session → 404 (no enumeration)
    await expect(svc.verify(TENANT, USER, { sessionId: started.id, otp: SANDBOX_EKYC_OTP })).rejects.toBeInstanceOf(EkycSessionNotFoundError);
  });

  it('anti-IDOR: another user cannot verify someone else\'s session (404)', async () => {
    const { svc } = build();
    const started = await svc.start(TENANT, USER, { docType: 'aadhaar', idNumber: VALID_AADHAAR });
    await expect(svc.verify(TENANT, OTHER, { sessionId: started.id, otp: SANDBOX_EKYC_OTP })).rejects.toBeInstanceOf(EkycSessionNotFoundError);
  });
});

// ---------------------------------------------------------------------------------------------------------------------------------
// PC-56 KYC-1a · the gates around the provider, each refused by name and each BEFORE the provider is called
// ---------------------------------------------------------------------------------------------------------------------------------
describe('EkycService · KYC-1a gates', () => {
  it('E-1 · no provider configured → EKYC_NOT_OFFERED (no_provider); nothing called, nothing written, nothing counted', async () => {
    const { svc, providerCalls, store, audits, outboxed, startsByUser } = build({ provider: new NotOfferedEkycProvider() });
    const e = await svc.start(TENANT, USER, { docType: 'aadhaar', idNumber: VALID_AADHAAR }).catch((x) => x);
    expect(e).toBeInstanceOf(EkycNotOfferedError);
    expect([e.code, e.httpStatus, e.details]).toEqual(['EKYC_NOT_OFFERED', 503, { reason: 'no_provider' }]);
    expect([providerCalls, store.size, audits.length, outboxed.length, startsByUser.size]).toEqual([[], 0, 0, 0, 0]);
    await expect(svc.verify(TENANT, USER, { sessionId: '66666666-6666-6666-6666-666666666666', otp: '123456' })).rejects.toBeInstanceOf(EkycNotOfferedError);
  });

  it('E-2 · the founder\'s switch kyc_ekyc OFF → EKYC_NOT_OFFERED (switched_off), even with a working provider', async () => {
    const { svc, providerCalls, store } = build({ flagOn: false });
    const e = await svc.start(TENANT, USER, { docType: 'aadhaar', idNumber: VALID_AADHAAR }).catch((x) => x);
    expect([e.code, e.details]).toEqual(['EKYC_NOT_OFFERED', { reason: 'switched_off' }]);
    expect([providerCalls, store.size]).toEqual([[], 0]);
  });

  it('E-2 · switching kyc_ekyc OFF mid-session stops the verify call too', async () => {
    const b = build();
    const started = await b.svc.start(TENANT, USER, { docType: 'aadhaar', idNumber: VALID_AADHAAR });
    b.flags.flagOn = false;
    await expect(b.svc.verify(TENANT, USER, { sessionId: started.id, otp: SANDBOX_EKYC_OTP })).rejects.toBeInstanceOf(EkycNotOfferedError);
    expect(b.providerCalls).toEqual(['start']);
  });

  it('E-3 · no consent, or a withdrawn one → EKYC_CONSENT_REQUIRED before the provider; with consent the session names it', async () => {
    for (const c of ['none', 'withdrawn'] as const) {
      const { svc, providerCalls, store } = build({ consent: c });
      const e = await svc.start(TENANT, USER, { docType: 'aadhaar', idNumber: VALID_AADHAAR }).catch((x) => x);
      expect(e).toBeInstanceOf(EkycConsentRequiredError);
      expect([e.code, e.httpStatus, providerCalls, store.size]).toEqual(['EKYC_CONSENT_REQUIRED', 403, [], 0]);
    }
    const ok = build();
    const started = await ok.svc.start(TENANT, USER, { docType: 'aadhaar', idNumber: VALID_AADHAAR });
    expect(ok.store.get(started.id)!.toProps().consentId).toBe('55555555-5555-5555-5555-555555555555');
    expect(ok.audits[0].newValue).toMatchObject({ provider: 'sandbox', consentId: '55555555-5555-5555-5555-555555555555' });
  });

  it('E-3 · a consent withdrawn between start and verify stops the verify call', async () => {
    const b = build();
    const started = await b.svc.start(TENANT, USER, { docType: 'aadhaar', idNumber: VALID_AADHAAR });
    b.consentState.v = 'withdrawn';
    await expect(b.svc.verify(TENANT, USER, { sessionId: started.id, otp: SANDBOX_EKYC_OTP })).rejects.toBeInstanceOf(EkycConsentRequiredError);
    expect(b.providerCalls).toEqual(['start']);
  });

  it('E-7 · no name on file → the provider cannot confirm a match → the document is filed PENDING for the desk, nothing verified', async () => {
    const { svc, kycInserts, roleWrites } = build({ fullName: null });
    const started = await svc.start(TENANT, USER, { docType: 'aadhaar', idNumber: VALID_AADHAAR });
    await svc.verify(TENANT, USER, { sessionId: started.id, otp: SANDBOX_EKYC_OTP });
    expect(kycInserts[0].status).toBe('pending');
    expect(roleWrites).toEqual([['worker', 'pending']]);
  });

  it('E-7 · a provider answer with NO name-match field is not a match (fail closed)', async () => {
    const silent: EkycProvider = {
      providerCode: 'sandbox', offered: true, paid: false,
      async start() { return { providerRef: 'ref_silent', otpRequired: true }; },
      async verify() { return { verified: true, vaultRef: 'vault_silent' }; },   // nameMatch absent
    };
    const { svc, kycInserts } = build({ provider: silent });
    const started = await svc.start(TENANT, USER, { docType: 'aadhaar', idNumber: VALID_AADHAAR });
    await svc.verify(TENANT, USER, { sessionId: started.id, otp: '123456' });
    expect(kycInserts[0].status).toBe('pending');
  });

  it('E-7 · the provider is given the name ON FILE, never a client value', async () => {
    const seen: Array<string | null> = [];
    const spy: EkycProvider = { providerCode: 'sandbox', offered: true, paid: false,
      async start(i) { seen.push(i.fullName); return { providerRef: 'ref_spy', otpRequired: true }; },
      async verify() { return { verified: false, failureReason: 'x' }; } };
    const { svc } = build({ provider: spy, fullName: 'Name On File' });
    await svc.start(TENANT, USER, { docType: 'aadhaar', idNumber: VALID_AADHAAR, fullName: 'Typed By Client' } as any);
    expect(seen).toEqual(['Name On File']);
  });

  it('E-10 · the 4th start in a day → EKYC_DAILY_LIMIT (429), the provider is not called a 4th time', async () => {
    const { svc, providerCalls } = build();
    for (let i = 0; i < 3; i++) await svc.start(TENANT, USER, { docType: 'pan', idNumber: 'ABCDE1234F' });
    const e = await svc.start(TENANT, USER, { docType: 'pan', idNumber: 'ABCDE1234F' }).catch((x) => x);
    expect([e.code, e.httpStatus, e.details]).toEqual(['EKYC_DAILY_LIMIT', 429, { limit: 3 }]);
    expect(providerCalls).toEqual(['start', 'start', 'start']);
  });

  it('E-10 · a malformed id is refused before it is counted', async () => {
    const { svc, startsByUser } = build();
    await expect(svc.start(TENANT, USER, { docType: 'aadhaar', idNumber: '123' })).rejects.toBeInstanceOf(InvalidGovIdError);
    expect(startsByUser.size).toBe(0);
  });

  it('D-2 · a PAID provider with no price set → KYC_PRICE_UNSET, by name, before the call', async () => {
    const paid: EkycProvider = { providerCode: 'vendor_stub', offered: true, paid: true,
      async start() { throw new Error('must not be called'); }, async verify() { throw new Error('must not be called'); } };
    const e = await build({ provider: paid }).svc.start(TENANT, USER, { docType: 'aadhaar', idNumber: VALID_AADHAAR }).catch((x) => x);
    expect([e.code, e.details]).toEqual(['KYC_PRICE_UNSET', { reason: 'kyc_price_unset' }]);
    const e2 = await build({ provider: paid, price: 500 }).svc.start(TENANT, USER, { docType: 'aadhaar', idNumber: VALID_AADHAAR }).catch((x) => x);
    expect(e2.code).toBe('KYC_CAP_UNSET');
  });
});
