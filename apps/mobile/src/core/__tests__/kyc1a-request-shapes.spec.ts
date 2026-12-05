// apps/mobile/src/core/__tests__/kyc1a-request-shapes.spec.ts · PC-56 KYC-1a · what the app SENDS for a bank / UPI add and an
// eKYC start must match the server's `.strict()` schemas (E-5), carry NO vault reference (E-6) and NO name (E-7: the server matches
// the name on file). And the typed eKYC refusals map to named sentences (E-1 / E-3 / E-10). Synthetic values only.
import { SdkError } from '@krishalaya/sdk-js';

const mockAdd = jest.fn(async () => ({ id: 'ba1' }));
const mockAddFull = jest.fn(async () => ({ id: 'ba2' }));
const mockStart = jest.fn(async () => ({ id: 's1', otpRequired: true, maskedId: 'XXXXXXXX0019' }));
jest.mock('../util/ids', () => ({ newId: () => 'id-1' }));
jest.mock('../api/client', () => ({
  apiClient: () => ({ bankAccounts: { add: (...a: unknown[]) => (mockAdd as any)(...a), addFull: (...a: unknown[]) => (mockAddFull as any)(...a) }, kyc: { startEkyc: (...a: unknown[]) => (mockStart as any)(...a) } }),
}));

import { addUpiAccount, addBankAccountFull } from '../../features/profile/profile.api';
import { addBank } from '../../features/kyc/bank.api';
import { startAadhaarEkyc, KYC_CONSENT_PURPOSE } from '../../features/kyc/kyc.api';
import { validateBankForm } from '../../features/kyc/bank-setup';
import { ekycErrorKey } from '../../features/kyc/ekyc-refusal';

// apps/api/src/modules/identity/dto/tokenise-bank-account.dto.ts and create-bank-account.dto.ts (both `.strict()`)
const SERVER_TOKENISE_KEYS = ['accountNumber', 'holderName', 'ifsc', 'isPrimary'];

beforeEach(() => { mockAdd.mockClear(); mockAddFull.mockClear(); mockStart.mockClear(); });

describe('KYC-1a · bank / UPI request shapes', () => {
  it('a UPI add sends the UPI ID and NO vaultRef (the server derives its own; a client one is refused)', async () => {
    await addUpiAccount({ upiId: 'test.farmer@upi', isPrimary: true });
    await addBank({ accountKind: 'upi', upiId: 'test.farmer@upi' });
    for (const call of mockAdd.mock.calls as unknown as Array<[Record<string, unknown>, string]>) {
      expect(call[0]).not.toHaveProperty('vaultRef');
      expect(call[0]).toMatchObject({ accountKind: 'upi', upiId: 'test.farmer@upi' });
    }
  });
  it('the screen-74 bank add body is exactly what the strict tokenise schema accepts (no accountType)', async () => {
    const v = validateBankForm({ holderName: 'Test Holder', accountNumber: '000111222333', confirmAccountNumber: '000111222333', ifsc: 'TEST0000001' });
    if (!v.ok) throw new Error('form should validate');
    await addBankAccountFull({ ...v.input, isPrimary: true });
    const body = (mockAddFull.mock.calls[0] as unknown as [Record<string, unknown>])[0];
    expect(Object.keys(body).sort()).toEqual(SERVER_TOKENISE_KEYS);
    expect(body).not.toHaveProperty('accountType');
  });
});

describe('KYC-1a · eKYC start', () => {
  it('sends the document type and number only — no name (matched server-side against the name on file)', async () => {
    await startAadhaarEkyc('999999990019');
    expect((mockStart.mock.calls[0] as unknown as [Record<string, unknown>])[0]).toEqual({ docType: 'aadhaar', idNumber: '999999990019' });
  });
  it('the consent purpose granted before a start is the one 0254 seeds', () => {
    expect(KYC_CONSENT_PURPOSE).toBe('kyc_identity_verification');
  });
  it('each typed refusal shows its own sentence', () => {
    const e = (code: string, status: number) => new SdkError(code, status, code);
    expect(ekycErrorKey(e('EKYC_NOT_OFFERED', 503))).toBe('kycAadhaar.notOffered.title');
    expect(ekycErrorKey(e('EKYC_CONSENT_REQUIRED', 403))).toBe('kycAadhaar.consent.required');
    expect(ekycErrorKey(e('EKYC_DAILY_LIMIT', 429))).toBe('kycAadhaar.tooMany');
    expect(ekycErrorKey(new Error('offline'))).toBe('kycAadhaar.failed');
  });
});
