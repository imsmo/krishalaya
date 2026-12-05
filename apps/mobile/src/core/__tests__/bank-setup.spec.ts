// Unit tests for the PURE add-bank helpers (features/kyc/bank-setup, screen 74). No React/native deps.
// The raw account number never leaves component state except to the server tokenise endpoint; these helpers only
// normalise + validate for UX (the server + penny-drop are the real authority).
import { isValidIfsc, normalizeIfsc, normalizeAccountNumber, isValidAccountNumber, validateBankForm } from '../../features/kyc/bank-setup';

describe('IFSC', () => {
  it('accepts a well-formed IFSC (4 letters + 0 + 6 alnum)', () => {
    expect(isValidIfsc('SBIN0001247')).toBe(true);
    expect(isValidIfsc('hdfc0abc123')).toBe(true); // case-insensitive
  });
  it('rejects malformed IFSC', () => {
    expect(isValidIfsc('SBIN1001247')).toBe(false); // 5th char not 0
    expect(isValidIfsc('SBI0001247')).toBe(false);  // too short
    expect(isValidIfsc('')).toBe(false);
  });
  it('normalizes spaces + case, caps at 11', () => {
    expect(normalizeIfsc('sbin 0001 247')).toBe('SBIN0001247');
    expect(normalizeIfsc('sbin0001247extra')).toBe('SBIN0001247');
  });
});

describe('account number', () => {
  it('keeps digits only, capped at 18', () => {
    expect(normalizeAccountNumber('1234-5678 90')).toBe('1234567890');
    expect(normalizeAccountNumber('1'.repeat(25))).toBe('1'.repeat(18));
  });
  it('valid at 9–18 digits', () => {
    expect(isValidAccountNumber('123456789')).toBe(true);
    expect(isValidAccountNumber('12345678')).toBe(false); // 8
    expect(isValidAccountNumber('1'.repeat(18))).toBe(true);
  });
});

describe('validateBankForm', () => {
  const good = { holderName: 'Ramesh Patel', accountNumber: '123456789012', confirmAccountNumber: '123456789012', ifsc: 'sbin0001247' };
  it('accepts a complete valid form and builds a normalised payload', () => {
    expect(validateBankForm(good)).toEqual({ ok: true, input: { accountNumber: '123456789012', ifsc: 'SBIN0001247', holderName: 'Ramesh Patel' } });
  });
  // PC-56 KYC-1a (E-5, survey §1D): the server's tokenise schema is `.strict()` with exactly accountNumber / ifsc / holderName /
  // isPrimary — the old `accountType` made EVERY add a 422. The payload must carry no other key (the screen adds isPrimary).
  it('KYC-1a · builds EXACTLY the keys the server\'s strict tokenise schema accepts — no account type', () => {
    const r = validateBankForm({ ...good, accountType: 'current' } as never);
    expect(r.ok).toBe(true);
    expect(r.ok && Object.keys(r.input).sort()).toEqual(['accountNumber', 'holderName', 'ifsc']);
    const SERVER_TOKENISE_KEYS = ['accountNumber', 'holderName', 'ifsc', 'isPrimary']; // apps/api …/dto/tokenise-bank-account.dto.ts
    expect(r.ok && Object.keys({ ...r.input, isPrimary: true }).every((k) => SERVER_TOKENISE_KEYS.includes(k))).toBe(true);
  });
  it('flags each failure in read order', () => {
    expect(validateBankForm({ ...good, holderName: 'R' })).toEqual({ ok: false, reason: 'name' });
    expect(validateBankForm({ ...good, accountNumber: '123', confirmAccountNumber: '123' })).toEqual({ ok: false, reason: 'account' });
    expect(validateBankForm({ ...good, confirmAccountNumber: '999999999999' })).toEqual({ ok: false, reason: 'mismatch' });
    expect(validateBankForm({ ...good, ifsc: 'BAD' })).toEqual({ ok: false, reason: 'ifsc' });
  });
});
