// Pure unit tests for the eKYC session state machine (Law 5: explicit, terminal states immutable).
// PC-56 KYC-1b (E-1): the DigiLocker shape created → redirected → callback_received → verified | failed | expired; `pending` remains
// for the KYC-1a OTP rows already written (retired flow), with its original moves.
import {
  EKYC_SESSION_STATUSES, EKYC_MAX_ATTEMPTS, isTerminalEkyc, canEkycTransition, assertEkycTransition, isOpenEkyc,
} from '../domain/ekyc-session.state';
import { IllegalEkycTransitionError } from '../domain/identity.errors';

describe('ekyc-session.state', () => {
  it('exposes the statuses (legacy pending + the DigiLocker shape) + an attempt cap', () => {
    expect([...EKYC_SESSION_STATUSES]).toEqual(['pending', 'created', 'redirected', 'callback_received', 'verified', 'failed', 'expired']);
    expect(EKYC_MAX_ATTEMPTS).toBeGreaterThan(0);
  });

  it('allows pending → verified/failed/expired only (legacy OTP rows)', () => {
    expect(canEkycTransition('pending', 'verified')).toBe(true);
    expect(canEkycTransition('pending', 'failed')).toBe(true);
    expect(canEkycTransition('pending', 'expired')).toBe(true);
    expect(canEkycTransition('pending', 'redirected')).toBe(false);
  });

  it('DigiLocker: created → redirected → callback_received → verified, never backwards, never skipping to callback', () => {
    expect(canEkycTransition('created', 'redirected')).toBe(true);
    expect(canEkycTransition('redirected', 'callback_received')).toBe(true);
    expect(canEkycTransition('callback_received', 'verified')).toBe(true);
    expect(canEkycTransition('created', 'callback_received')).toBe(false);
    expect(canEkycTransition('callback_received', 'redirected')).toBe(false);
    expect(canEkycTransition('redirected', 'created')).toBe(false);
    for (const s of ['created', 'redirected', 'callback_received'] as const) {
      expect(isOpenEkyc(s)).toBe(true);
      expect(canEkycTransition(s, 'failed')).toBe(true);
      expect(canEkycTransition(s, 'expired')).toBe(true);
    }
  });

  it('treats verified/failed/expired as terminal (no further transitions)', () => {
    for (const t of ['verified', 'failed', 'expired'] as const) {
      expect(isTerminalEkyc(t)).toBe(true);
      expect(isOpenEkyc(t)).toBe(false);
      for (const to of ['pending', 'created', 'redirected', 'callback_received', 'verified'] as const) expect(canEkycTransition(t, to)).toBe(false);
    }
    expect(isTerminalEkyc('pending')).toBe(false);
  });

  it('assertEkycTransition throws a typed error on an illegal move', () => {
    expect(() => assertEkycTransition('pending', 'verified')).not.toThrow();
    expect(() => assertEkycTransition('verified', 'failed')).toThrow(IllegalEkycTransitionError);
    expect(() => assertEkycTransition('failed', 'verified')).toThrow(IllegalEkycTransitionError);
    expect(() => assertEkycTransition('created', 'callback_received')).toThrow(IllegalEkycTransitionError);
  });
});
