// modules/identity/__tests__/ekyc-provider.provider.spec.ts · [DEV-31] → PC-56 KYC-1a (E-1) · THE BINDING NEVER FAKES A VENDOR.
// The DI factory flips purely on config: EKYC_PROVIDER_KIND='sandbox' outside production binds SandboxEkycProvider (dev/test only);
// EVERY other kind — `none`, the old generic `http`, a vendor name with no adapter in this build (karza, digilocker), or `sandbox` in
// production — binds NotOfferedEkycProvider, which refuses EKYC_NOT_OFFERED and calls nothing. (Before KYC-1a any non-sandbox kind bound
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

  it.each(['none', 'http', 'karza', 'digilocker', 'Digilocker'])('kind %s binds NotOfferedEkycProvider — never a fake vendor, never the sandbox', (kind) => {
    const gw = bindEkycProvider({ ekyc: { kind: kind.toLowerCase(), baseUrl: 'https://ekyc.example.test', apiKey: 'test-ekyc-apikey-unset' }, isProd: false } as any);
    expect(gw).toBeInstanceOf(NotOfferedEkycProvider);
    expect([gw.providerCode, gw.offered]).toEqual(['none', false]);
  });

  it('the sandbox is never bound in production (even if boot were bypassed)', () => {
    expect(bindEkycProvider({ ekyc: { kind: 'sandbox', baseUrl: '', apiKey: '' }, isProd: true } as any)).toBeInstanceOf(NotOfferedEkycProvider);
  });

  it('the not-offered provider refuses by name and makes no network call', async () => {
    const calls: string[] = [];
    const saved = global.fetch;
    global.fetch = (async (url: string) => { calls.push(String(url)); return { ok: true } as any; }) as any;
    const gw = new NotOfferedEkycProvider();
    await expect(gw.start()).rejects.toBeInstanceOf(EkycNotOfferedError);
    await expect(gw.verify()).rejects.toBeInstanceOf(EkycNotOfferedError);
    global.fetch = saved;
    expect(calls).toEqual([]);
  });
});
