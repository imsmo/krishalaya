// modules/identity/__tests__/bank-account-kyc-gate.spec.ts · KV-BL-067 follow-up.
// Finding (S3 review, mirrored on the identity side): BankAccountService.add / addFullBankAccount
// added a NEW payout destination with no KYC check anywhere in modules/identity — an unapproved
// self-serve caller (kyc_status='none'/'pending'/'rejected'/'expired' on every active role in this
// tenant) could register a bank account or tokenise a raw one. Fix: gate both paths on
// UserTenantRoleRepository.callerKycVerified (mirrors payments' PayoutRepository.callerKycVerified)
// BEFORE any side effect — including the gateway tokenise call in addFullBankAccount, which mints a
// real vault token upstream and must never fire for an unverified caller.
//
// Unit-level with mocked collaborators — mirrors modules/payments/__tests__/payout-kyc-gate.spec.ts.
import { BankAccountService } from '../services/bank-account.service';
import { BankAccountKycRequiredError, BankVaultRefFromClientError, BankAccountNeedsTokeniseError, BankUpiIdInvalidError } from '../domain/identity.errors';

type Kyc = 'none' | 'pending' | 'verified' | 'rejected' | 'expired';

function harness(kyc: Kyc) {
  const tx = { query: jest.fn(), tenantId: 't1', userId: 'u1' };
  const uow = { run: jest.fn((_tenantId: string, fn: (tx: any) => any) => fn(tx)) };
  const tokeniser = { tokeniseBank: jest.fn(async () => ({ vaultRef: 'vault1', last4: '1234' })), providerCode: 'razorpayx' };
  const audit = { write: jest.fn(async () => undefined) };
  const repo = {
    unsetPrimary: jest.fn(async () => undefined),
    insert: jest.fn(async () => undefined),
    listByUser: jest.fn(async () => []),
  };
  const utr = {
    // mirrors UserTenantRoleRepository.callerKycVerified's SQL: only 'verified' + active satisfies the gate
    callerKycVerified: jest.fn(async () => kyc === 'verified'),
  };
  const svc = new BankAccountService(uow as any, tokeniser as any, audit as any, repo as any, utr as any);
  return { svc, repo, tokeniser, audit, utr };
}

// PC-56 KYC-1a (E-6): the client sends the UPI ID only — the server derives the reference; a client `vaultRef` is refused (below)
const addDto = { accountKind: 'upi' as const, upiId: 'farmer@upi', isPrimary: false };
const tokeniseDto = { accountNumber: '123456789012', ifsc: 'HDFC0001234', holderName: 'A Farmer', isPrimary: false };

describe('BankAccountService.add — KYC gate (KV-BL-067 follow-up)', () => {
  it.each(['none', 'pending', 'rejected', 'expired'] as Kyc[])(
    'kyc_status=%s → 403 BankAccountKycRequiredError, no side effects',
    async (kyc) => {
      const h = harness(kyc);
      await expect(h.svc.add('t1', 'u1', addDto)).rejects.toThrow(BankAccountKycRequiredError);
      expect(h.repo.unsetPrimary).not.toHaveBeenCalled();
      expect(h.repo.insert).not.toHaveBeenCalled();
    },
  );

  it('kyc_status=verified → proceeds and inserts the bank account', async () => {
    const h = harness('verified');
    const out = await h.svc.add('t1', 'u1', addDto);
    expect(out).toMatchObject({ id: expect.any(String) });
    expect(h.repo.insert).toHaveBeenCalled();
  });
});

describe('BankAccountService.addFullBankAccount — KYC gate (KV-BL-067 follow-up)', () => {
  it.each(['none', 'pending', 'rejected', 'expired'] as Kyc[])(
    'kyc_status=%s → 403 BankAccountKycRequiredError, gateway is NEVER called',
    async (kyc) => {
      const h = harness(kyc);
      await expect(h.svc.addFullBankAccount('t1', 'u1', tokeniseDto)).rejects.toThrow(BankAccountKycRequiredError);

      // the gate runs BEFORE the tokenise call — an unverified caller must never reach the gateway,
      // never mind the DB insert / audit write.
      expect(h.tokeniser.tokeniseBank).not.toHaveBeenCalled();
      expect(h.repo.insert).not.toHaveBeenCalled();
      expect(h.audit.write).not.toHaveBeenCalled();
    },
  );

  it('kyc_status=verified → proceeds to tokenise and persist', async () => {
    const h = harness('verified');
    const out = await h.svc.addFullBankAccount('t1', 'u1', tokeniseDto);
    expect(out).toMatchObject({ id: expect.any(String) });
    expect(h.tokeniser.tokeniseBank).toHaveBeenCalled();
    expect(h.repo.insert).toHaveBeenCalled();
    expect(h.audit.write).toHaveBeenCalled();
  });

  it('the error is user-safe: stable code, 403, and never echoes back the actual kyc_status', async () => {
    const h = harness('rejected');
    try {
      await h.svc.addFullBankAccount('t1', 'u1', tokeniseDto);
      throw new Error('expected addFullBankAccount to throw');
    } catch (e) {
      const err = e as BankAccountKycRequiredError;
      expect(err).toBeInstanceOf(BankAccountKycRequiredError);
      expect(err.code).toBe('BANK_ACCOUNT_KYC_REQUIRED');
      expect(err.httpStatus).toBe(403);
      expect(err.message.toLowerCase()).not.toMatch(/none|pending|rejected|expired/);
      expect(err.details ?? {}).toEqual({});
    }
  });
});

// PC-56 KYC-1a (E-6, survey F-9) · a payout destination is NEVER created from a vault reference the client supplies.
describe('BankAccountService.add — no client-supplied vault reference (KYC-1a E-6)', () => {
  it.each([
    ['a UPI destination', { accountKind: 'upi' as const, upiId: 'farmer@upi', vaultRef: 'fa_attacker_chosen', isPrimary: false }],
    ['a bank account', { accountKind: 'bank' as const, accountLast4: '1234', ifsc: 'HDFC0001234', vaultRef: 'fa_attacker_chosen', isPrimary: true }],
  ])('%s carrying a client vaultRef → BANK_VAULT_REF_FROM_CLIENT (422), even for a verified caller; nothing written', async (_n, dto) => {
    const h = harness('verified');
    const e = await h.svc.add('t1', 'u1', dto as any).catch((x) => x);
    expect(e).toBeInstanceOf(BankVaultRefFromClientError);
    expect([e.code, e.httpStatus]).toEqual(['BANK_VAULT_REF_FROM_CLIENT', 422]);
    expect(h.repo.insert).not.toHaveBeenCalled();
  });

  it('a bank account without a vaultRef still cannot use the plain add → BANK_ACCOUNT_NEEDS_TOKENISE', async () => {
    const h = harness('verified');
    await expect(h.svc.add('t1', 'u1', { accountKind: 'bank', ifsc: 'HDFC0001234', isPrimary: false } as any)).rejects.toBeInstanceOf(BankAccountNeedsTokeniseError);
    expect(h.repo.insert).not.toHaveBeenCalled();
  });

  it('a UPI destination with a malformed UPI ID → BANK_UPI_ID_INVALID', async () => {
    const h = harness('verified');
    await expect(h.svc.add('t1', 'u1', { accountKind: 'upi', upiId: 'not-a-vpa', isPrimary: false } as any)).rejects.toBeInstanceOf(BankUpiIdInvalidError);
  });

  it('the stored reference is the SERVER\'s own, derived from the UPI ID, and the account reads unverified', async () => {
    const h = harness('verified');
    await h.svc.add('t1', 'u1', { accountKind: 'upi', upiId: 'Farmer@UPI', isPrimary: false } as any);
    const b = (h.repo.insert.mock.calls[0] as any[])[1];
    expect(b.toProps().vaultRef).toBe('upi:farmer@upi');
    expect(b.toPublic().verified).toBe(false);
  });
});
