// modules/communication/__tests__/follow1e-token-tamper.spec.ts · PC-56 FOLLOW-1e — the tamper helper the notify1c C2 integration test uses
// (test/helpers/tamper.ts) ALWAYS changes the decoded bytes, so a tampered unsubscribe token is ALWAYS refused. 200 fresh tokens (each with
// its own key and clock, so each MAC is different), tampered in the MAC and in the payload.
import { randomBytes } from 'crypto';
import { signUnsubscribeToken, verifyUnsubscribeToken } from '../domain/unsubscribe-token';
import { tamperBase64url } from '../../../../test/helpers/tamper';

const U = '00000000-0000-4000-8000-0000000000aa';
const T = '00000000-0000-4000-8000-0000000000bb';

describe('FOLLOW-1e · the tamper helper (notify1c C2)', () => {
  it('200 runs: the tampered MAC and the tampered payload decode to different bytes, and verify refuses both', () => {
    const lastCharsSeen = new Set<string>();
    for (let run = 0; run < 200; run++) {
      const key = randomBytes(24).toString('hex');
      const now = new Date(Date.UTC(2026, 11, 1) + run * 997_000);
      const tok = signUnsubscribeToken(key, { userId: U, tenantId: T, now });
      const [payload, mac] = tok.split('.');
      lastCharsSeen.add(mac[mac.length - 1]);
      const badMac = tamperBase64url(mac);
      const badPayload = tamperBase64url(payload);
      expect([run, Buffer.from(badMac, 'base64url').equals(Buffer.from(mac, 'base64url'))]).toEqual([run, false]);
      expect([run, Buffer.from(badPayload, 'base64url').equals(Buffer.from(payload, 'base64url'))]).toEqual([run, false]);
      expect([run, verifyUnsubscribeToken(key, `${payload}.${badMac}`, now)]).toEqual([run, { ok: false, reason: 'bad_signature' }]);
      expect([run, verifyUnsubscribeToken(key, `${badPayload}.${mac}`, now).ok]).toEqual([run, false]);
      expect([run, verifyUnsubscribeToken(key, tok, now).ok]).toEqual([run, true]);          // the untampered token still verifies
    }
    // the runs cover the MAC endings that fooled the old last-character tamper (B, C, D: only discarded bits changed)
    expect(lastCharsSeen.size).toBeGreaterThan(1);
  });
  it('the old last-character tamper is NOT a tamper when the MAC ends in B, C or D (why C2 flaked) — the new one is', () => {
    const mac = 'x'.repeat(42) + 'C';                                     // 43 chars, like an HMAC-SHA256 in base64url
    const old = `${mac.slice(0, -1)}${mac.endsWith('A') ? 'B' : 'A'}`;
    expect(Buffer.from(old, 'base64url').equals(Buffer.from(mac, 'base64url'))).toBe(true);
    expect(Buffer.from(tamperBase64url(mac), 'base64url').equals(Buffer.from(mac, 'base64url'))).toBe(false);
  });
});
