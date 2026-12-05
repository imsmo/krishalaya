// modules/identity/__tests__/fake-vendor.conformance.spec.ts · PC-56 KYC-1b (E-2) · THE KIT, RUN ON THE MADE-UP VENDOR.
// FakeVendorAdapter (gateway/fake-vendor.adapter.ts) against its stub on 127.0.0.1 (test/helpers/kyc1b-stubs.ts), through the REAL
// ResilienceService (timeout + breaker). The fake vendor's protocol is invented for tests — it is no real vendor's API (D-12).
import { runEkycAdapterConformance } from './ekyc-adapter.conformance';
import { FakeVendorAdapter } from '../gateway/fake-vendor.adapter';
import { ResilienceService } from '../../../core/resilience/resilience.service';
import { startFakeIdentityVendor, FAKE_VENDOR_KEY, FAKE_VENDOR_CALLBACK_SECRET, FAKE_VENDOR_FORBIDDEN } from '../../../../test/helpers/kyc1b-stubs';

const noMetrics = { inc() {}, observe() {}, gauge() {} } as any;

runEkycAdapterConformance('FakeVendorAdapter (made-up dev/test vendor)', async () => {
  const stub = await startFakeIdentityVendor();
  const adapter = new FakeVendorAdapter({ baseUrl: stub.url, apiKey: FAKE_VENDOR_KEY, callbackSecret: FAKE_VENDOR_CALLBACK_SECRET, timeoutMs: 400 }, new ResilienceService(noMetrics));
  return {
    h: {
      adapter,
      forbidden: Object.values(FAKE_VENDOR_FORBIDDEN).concat(['Synthetic Father']),
      lastStartRequest: () => [...stub.requests].reverse().find((r) => r.path === '/fake-vendor/v1/sessions')?.body ?? null,
      setOutcome: (ref, status) => stub.setOutcome(ref, { status }),
      callbackBody: (ref) => JSON.stringify({ session_ref: ref }),
      signCallback: (raw) => ({ 'x-fake-signature': stub.sign(raw) }),
      setDown: (m) => { stub.mode = m; },
      samplePan: 'ABCDE1234F',
      sampleGstin: '24ABCDE1234F1Z6',
    },
    close: () => stub.close(),
  };
});
