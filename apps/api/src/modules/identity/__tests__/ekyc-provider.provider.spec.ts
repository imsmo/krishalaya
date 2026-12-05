// modules/identity/__tests__/ekyc-provider.provider.spec.ts · [DEV-31] → PC-56 KYC-1a (E-1) · THE BINDING NEVER FAKES A VENDOR.
// The DI factory flips purely on config: EKYC_PROVIDER_KIND='sandbox' outside production binds SandboxEkycProvider (dev/test only);
// EVERY other kind — `none`, the old generic `http`, a vendor name with no adapter in this build (karza, digilocker), or `sandbox` in
// production — binds NotOfferedEkycProvider (KYC-1b: karza / digio bind it under their own code with reason awaiting_contract), which refuses EKYC_NOT_OFFERED and calls nothing. (Before KYC-1a any non-sandbox kind bound
// a generic HTTP adapter posting to an invented /v1/ekyc/* contract, recorded as provider 'http'; that adapter is deleted.)
import { ekycProviderProvider, bindEkycProvider } from '../gateway/ekyc-provider.provider';
import { SandboxEkycProvider } from '../gateway/sandbox-ekyc.provider';
import { NotOfferedEkycProvider } from '../gateway/not-offered-ekyc.provider';
import { EkycNotOfferedError } from '../domain/identity.errors';

describe('ekycProviderProvider (config-driven: sandbox in dev/test, otherwise not offered)', () => {
  it('binds SandboxEkycProvider when EKYC_PROVIDER_KIND is unset/sandbox (dev/test-only default)', async () => {
    const config = { ekyc: { kind: 'sandbox', baseUrl: '', apiKey: '' }, isProd: false } as any;
    const gw = await (ekycProviderProvider as any).useFactory(config);
    expect(gw).toBeInstanceOf(SandboxEkycProvider);
    expect([gw.providerCode, gw.offered, gw.paid]).toEqual(['sandbox', true, false]);
  });

  it.each(['none', 'http', 'digilocker', 'Digilocker', 'signzy'])('kind %s binds NotOfferedEkycProvider (no_provider) — never a fake vendor, never the sandbox', (kind) => {
    const gw = bindEkycProvider({ ekyc: { kind: kind.toLowerCase(), baseUrl: 'https://ekyc.example.test', apiKey: 'test-ekyc-apikey-unset' }, isProd: false } as any);
    expect(gw).toBeInstanceOf(NotOfferedEkycProvider);
    expect([gw.providerCode, gw.offered, gw.notOfferedReason]).toEqual(['none', false, 'no_provider']);
  });

  // PC-56 KYC-1b (D-12): karza / digio publish no public specification — their kinds are REGISTERED but bind a refusal that names the
  // vendor and says why (awaiting_contract), in dev and in production alike. No endpoint of theirs is written anywhere.
  it.each(['karza', 'digio', 'Karza'])('kind %s binds NotOfferedEkycProvider(awaiting_contract) under its own code — never an invented adapter', (kind) => {
    for (const isProd of [false, true]) {
      const gw = bindEkycProvider({ ekyc: { kind, baseUrl: 'https://ekyc.example.test', apiKey: 'test-ekyc-apikey-unset' }, isProd } as any);
      expect(gw).toBeInstanceOf(NotOfferedEkycProvider);
      expect([gw.providerCode, gw.offered, gw.notOfferedReason]).toEqual([kind.toLowerCase(), false, 'awaiting_contract']);
    }
  });

  it('the made-up FakeVendor binds only outside production, only with url + key + callback secret', () => {
    const resilience = { configure() {}, run: async (_d: string, fn: () => Promise<unknown>) => fn() } as any;
    const full = { kind: 'fake', baseUrl: 'http://127.0.0.1:1', apiKey: 'test-fake-vendor-key-0000', callbackSecret: 'test-fake-callback-secret' };
    expect(bindEkycProvider({ ekyc: full, isProd: false } as any, resilience).providerCode).toBe('fake');
    expect(bindEkycProvider({ ekyc: full, isProd: true } as any, resilience)).toBeInstanceOf(NotOfferedEkycProvider);
    expect(bindEkycProvider({ ekyc: { ...full, callbackSecret: '' }, isProd: false } as any, resilience)).toBeInstanceOf(NotOfferedEkycProvider);
  });

  it('the sandbox is never bound in production (even if boot were bypassed)', () => {
    expect(bindEkycProvider({ ekyc: { kind: 'sandbox', baseUrl: '', apiKey: '' }, isProd: true } as any)).toBeInstanceOf(NotOfferedEkycProvider);
  });

  it('the not-offered provider refuses by name and makes no network call', async () => {
    const calls: string[] = [];
    const saved = global.fetch;
    global.fetch = (async (url: string) => { calls.push(String(url)); return { ok: true } as any; }) as any;
    const gw = new NotOfferedEkycProvider();
    await expect(gw.startIdentityCheck()).rejects.toBeInstanceOf(EkycNotOfferedError);
    await expect(gw.fetchResult()).rejects.toBeInstanceOf(EkycNotOfferedError);
    await expect(gw.verifyPan()).rejects.toBeInstanceOf(EkycNotOfferedError);
    await expect(gw.verifyGstin()).rejects.toBeInstanceOf(EkycNotOfferedError);
    expect(gw.verifyCallback()).toEqual({ ok: false, reason: 'signature' });
    global.fetch = saved;
    expect(calls).toEqual([]);
  });
});
