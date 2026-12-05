// modules/identity/__tests__/ekyc-adapter.conformance.ts · PC-56 KYC-1b (E-2) · THE CONFORMANCE KIT EVERY IDENTITY ADAPTER MUST PASS.
//
// Vendor-neutral: it knows the PORT (gateway/ekyc-provider.port.ts), never a vendor's wire format. A harness supplies the adapter wired
// to a stub of its vendor on 127.0.0.1 and four levers (make the next result verified / failed / pending, sign a callback, build a
// callback body, take the vendor down). When the founder brings a vendor's contract documents, that vendor's adapter gets a harness
// and must pass THIS file unchanged before it can be bound. What it proves:
//   1. start gives a redirect URL and an opaque session reference; the vendor got our reference + nonce, never an id number;
//   2. a callback is a HINT: a good signature yields ONLY `{ sessionRef }` (whatever verdict the body claims), a bad one is refused;
//   3. the server's fetch is the verdict — and what crosses the port is EXACTLY `IdentityResult`'s keys: no photo, address, date of birth,
//      XML or full number survives, the last-4 is four characters;
//   4. failed and pending are reported as such and never as verified;
//   5. PAN / GSTIN answers obey the same shape;
//   6. an outage DEGRADES to a typed 503 (EKYC_PROVIDER_UNAVAILABLE) quickly — it never hangs (Law 12).
import { EkycProvider, IDENTITY_RESULT_KEYS, IdentityResult } from '../gateway/ekyc-provider.port';
import { EkycProviderError } from '../domain/identity.errors';

export interface EkycConformanceHarness {
  adapter: EkycProvider;
  /** strings the vendor's raw answers carry that must NEVER cross the port (full number, photo, address, dob, xml, …) */
  forbidden: string[];
  /** what the vendor received on start (to prove no id material was sent and our nonce was) */
  lastStartRequest(): Record<string, unknown> | null;
  setOutcome(sessionRef: string, status: 'verified' | 'failed' | 'pending'): void;
  callbackBody(sessionRef: string): string;
  signCallback(raw: string): Record<string, string>;
  setDown(mode: 'ok' | 'down' | 'hang'): void;
  samplePan: string;
  sampleGstin: string;
}

const NONCE = 'conformance-nonce-AbC123';
const subject = { reference: '01900000-0000-7000-8000-00000000c0f0', fullName: 'Synthetic Person' };

function assertPortShape(r: IdentityResult, forbidden: string[]) {
  expect(Object.keys(r).sort()).toEqual([...IDENTITY_RESULT_KEYS].sort());
  if (r.last4 !== null) expect(r.last4).toMatch(/^[0-9A-Z]{4}$/);
  const json = JSON.stringify(r);
  for (const f of forbidden) expect(json).not.toContain(f);
  expect(r.verified).toBe(r.status === 'verified');
}

export function runEkycAdapterConformance(label: string, make: () => Promise<{ h: EkycConformanceHarness; close: () => Promise<void> }>): void {
  describe(`eKYC adapter conformance · ${label}`, () => {
    let h: EkycConformanceHarness; let close: () => Promise<void>;
    beforeAll(async () => { const m = await make(); h = m.h; close = m.close; });
    afterAll(async () => { await close(); });
    afterEach(() => h.setDown('ok'));

    it('1 · start → a redirect URL + an opaque session ref; the vendor got our reference and nonce, no id number', async () => {
      const s = await h.adapter.startIdentityCheck({ subject, purpose: 'aadhaar_digilocker', consentId: '01900000-0000-7000-8000-00000000c0f1', state: NONCE });
      expect(s.redirectUrl).toMatch(/^https:\/\//);
      expect(s.sessionRef).toMatch(/^[A-Za-z0-9_\-:.]{1,120}$/);
      const sent = JSON.stringify(h.lastStartRequest());
      expect(sent).toContain(subject.reference);
      expect(sent).toContain(NONCE);
      expect(sent).not.toMatch(/\b\d{12}\b/);   // no Aadhaar-shaped number travels on start
      expect(h.adapter.offered).toBe(true);
      expect(h.adapter.providerCode).toMatch(/^[a-z][a-z0-9_]{1,30}$/);
    });

    it('2 · a callback is a HINT — a good signature yields only the session ref (a claimed verdict is dropped); a bad one is refused', async () => {
      const s = await h.adapter.startIdentityCheck({ subject, purpose: 'aadhaar_digilocker', consentId: 'c', state: NONCE });
      const raw = h.callbackBody(s.sessionRef);
      const good = h.adapter.verifyCallback({ rawBody: raw, headers: h.signCallback(raw) });
      expect(good).toEqual({ ok: true, hint: { sessionRef: s.sessionRef } });
      const claiming = JSON.stringify({ ...JSON.parse(raw), status: 'verified', verified: true, last4: '0000' });
      const v2 = h.adapter.verifyCallback({ rawBody: claiming, headers: h.signCallback(claiming) });
      expect(v2).toEqual({ ok: true, hint: { sessionRef: s.sessionRef } });
      expect(h.adapter.verifyCallback({ rawBody: raw, headers: {} })).toEqual({ ok: false, reason: 'signature' });
      const tampered = raw.replace(s.sessionRef, `${s.sessionRef}x`);
      expect(h.adapter.verifyCallback({ rawBody: tampered, headers: h.signCallback(raw) })).toEqual({ ok: false, reason: 'signature' });
    });

    it('3 · the server fetch is the verdict; EXACTLY the port\'s keys cross — no photo, address, dob, XML or full number', async () => {
      const s = await h.adapter.startIdentityCheck({ subject, purpose: 'aadhaar_digilocker', consentId: 'c', state: NONCE });
      h.setOutcome(s.sessionRef, 'verified');
      const r = await h.adapter.fetchResult(s.sessionRef);
      assertPortShape(r, h.forbidden);
      expect([r.status, r.verified, r.docType]).toEqual(['verified', true, 'aadhaar_digilocker']);
      expect(r.last4).not.toBeNull();
    });

    it('4 · failed and pending are never verified', async () => {
      const s = await h.adapter.startIdentityCheck({ subject, purpose: 'aadhaar_digilocker', consentId: 'c', state: NONCE });
      h.setOutcome(s.sessionRef, 'failed');
      const f = await h.adapter.fetchResult(s.sessionRef);
      assertPortShape(f, h.forbidden);
      expect([f.status, f.verified]).toEqual(['failed', false]);
      expect(f.failureReason).toMatch(/^[a-z0-9_]{1,60}$/);
      h.setOutcome(s.sessionRef, 'pending');
      const p = await h.adapter.fetchResult(s.sessionRef);
      expect([p.status, p.verified]).toEqual(['pending', false]);
    });

    it('5 · PAN and GSTIN answers obey the same shape; the full number never comes back', async () => {
      const pan = await h.adapter.verifyPan({ pan: h.samplePan, fullName: subject.fullName });
      assertPortShape(pan, [...h.forbidden, h.samplePan]);
      expect(pan.docType).toBe('pan');
      const g = await h.adapter.verifyGstin({ gstin: h.sampleGstin });
      assertPortShape(g, [...h.forbidden, h.sampleGstin]);
      expect(g.docType).toBe('gstin');
    });

    it('6 · an outage degrades to a typed 503 — a down vendor and a hanging one both, never a hang', async () => {
      for (const mode of ['down', 'hang'] as const) {
        h.setDown(mode);
        const t0 = Date.now();
        const e = await h.adapter.fetchResult('anything').catch((x) => x);
        expect(e).toBeInstanceOf(EkycProviderError);
        expect([e.code, e.httpStatus]).toEqual(['EKYC_PROVIDER_UNAVAILABLE', 503]);
        expect(Date.now() - t0).toBeLessThan(5000);
      }
    });
  });
}
