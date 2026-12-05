// PC-56 KYC-1a · the pure rules of "KYC, said truly" (brief §C unit list). Synthetic values only — no real person, number or place.
//   • D-4 / E-9: the farmer role needs identity AND land (evidence groups); eKYC identity counts toward it.
//   • E-8: business-KYC review — nobody reviews their own profile; the submitter is never the checker.
//   • D-2 / E-10: the daily start limit (3 per IST day) and the spend decision for a PAID check (NULL price/cap → refused by name).
//   • E-5 / E-6 / E-7: the request shapes the server's `.strict()` schemas accept (no accountType, no client name on eKYC; a client
//     vaultRef is parsed only so the service can refuse it by name).
import { roleMapFrom, deriveRoleStatus, hasValidEvidence, planRoleWrites, groupsOfRole, DocFact } from '../domain/kyc-role-scope';
import { businessKycReviewRefusals } from '../domain/business-kyc.rules';
import { startAllowed, spendDecision, kycBudgetDay, intSettingOrNull, checkForDocType, KYC_SPEND_SETTING_KEYS } from '../domain/kyc-spend';
import { TokeniseBankAccountSchema } from '../dto/tokenise-bank-account.dto';
import { StartEkycSchema } from '../dto/ekyc.dto';
import { CreateBankAccountSchema } from '../dto/create-bank-account.dto';
import { upiVaultRef } from '../domain/bank-account.entity';

const TODAY = '2026-12-05';
// 0180's rows + 0254's: land_record evidences farmer in group 1, aadhaar in group 2; worker keeps one group
const MAP = roleMapFrom([
  { docTypeCode: 'land_record', roleCode: 'farmer', evidenceGroup: 1 },
  { docTypeCode: 'aadhaar', roleCode: 'farmer', evidenceGroup: 2 },
  { docTypeCode: 'aadhaar', roleCode: 'worker', evidenceGroup: 1 },
  { docTypeCode: 'land_record', roleCode: 'pashupalak', evidenceGroup: 1 },
]);
const doc = (o: Partial<DocFact>): DocFact => ({ docTypeCode: 'land_record', status: 'verified', roleCode: null, validUntil: null, decidedAt: '2026-11-01T10:00:00.000000Z', ...o });

describe('KYC-1a · D-4 / E-9 · a farmer is verified on identity AND land', () => {
  it('the farmer role has two evidence groups; every other role keeps one', () => {
    expect(groupsOfRole(MAP, 'farmer')).toEqual([1, 2]);
    expect(groupsOfRole(MAP, 'worker')).toEqual([1]);
    expect(groupsOfRole(MAP, 'pashupalak')).toEqual([1]);
  });
  it('land record alone → NOT verified (pending: awaiting identity), and not valid evidence for the money gate', () => {
    expect(deriveRoleStatus('farmer', [doc({})], MAP, TODAY)).toBe('pending');
    expect(hasValidEvidence('farmer', [doc({})], MAP, TODAY)).toBe(false);
  });
  it('identity alone → NOT verified either', () => {
    expect(deriveRoleStatus('farmer', [doc({ docTypeCode: 'aadhaar' })], MAP, TODAY)).toBe('pending');
    expect(hasValidEvidence('farmer', [doc({ docTypeCode: 'aadhaar' })], MAP, TODAY)).toBe(false);
  });
  it('land + an eKYC identity → verified (eKYC now counts toward the farmer role)', () => {
    const docs = [doc({}), doc({ docTypeCode: 'aadhaar' })];
    expect(deriveRoleStatus('farmer', docs, MAP, TODAY)).toBe('verified');
    expect(hasValidEvidence('farmer', docs, MAP, TODAY)).toBe(true);
  });
  it('a lapsed land record with a valid identity → expired; a rejected one → rejected', () => {
    expect(deriveRoleStatus('farmer', [doc({ validUntil: '2026-12-04', status: 'expired' }), doc({ docTypeCode: 'aadhaar' })], MAP, TODAY)).toBe('expired');
    expect(deriveRoleStatus('farmer', [doc({ status: 'rejected' }), doc({ docTypeCode: 'aadhaar' })], MAP, TODAY)).toBe('rejected');
  });
  it('a pending document in either group → pending', () => {
    expect(deriveRoleStatus('farmer', [doc({}), doc({ docTypeCode: 'aadhaar', status: 'pending' })], MAP, TODAY)).toBe('pending');
  });
  it('the projection moves a land-only verified farmer off verified (the money gate reads the same)', () => {
    expect(planRoleWrites([{ roleCode: 'farmer', kycStatus: 'verified', isActive: true }], [doc({})], MAP, TODAY))
      .toEqual([{ roleCode: 'farmer', from: 'verified', to: 'pending' }]);
  });
  it('one-group roles are unchanged: an Aadhaar alone still verifies a worker, a land record a pashupalak', () => {
    expect(deriveRoleStatus('worker', [doc({ docTypeCode: 'aadhaar' })], MAP, TODAY)).toBe('verified');
    expect(deriveRoleStatus('pashupalak', [doc({})], MAP, TODAY)).toBe('verified');
  });
  it('a map built without groups reads every row as group 1 (0180\'s rule)', () => {
    const plain = roleMapFrom([{ docTypeCode: 'land_record', roleCode: 'farmer' }, { docTypeCode: 'aadhaar', roleCode: 'farmer' }]);
    expect(deriveRoleStatus('farmer', [doc({})], plain, TODAY)).toBe('verified');
  });
});

describe('KYC-1a · E-8 · business-KYC review: maker ≠ checker, never your own', () => {
  const ME = 'u-subject';
  it('the person the profile belongs to cannot review it', () => {
    expect(businessKycReviewRefusals({ subjectUserId: ME, submittedBy: ME, reviewerId: ME })).toEqual(['OWN_PROFILE', 'MAKER_IS_CHECKER']);
    expect(businessKycReviewRefusals({ subjectUserId: ME, submittedBy: null, reviewerId: ME })).toEqual(['OWN_PROFILE', 'MAKER_IS_CHECKER']);
  });
  it('whoever submitted it cannot review it', () => {
    expect(businessKycReviewRefusals({ subjectUserId: ME, submittedBy: 'u-maker', reviewerId: 'u-maker' })).toEqual(['MAKER_IS_CHECKER']);
  });
  it('a different reviewer is allowed', () => {
    expect(businessKycReviewRefusals({ subjectUserId: ME, submittedBy: ME, reviewerId: 'u-checker' })).toEqual([]);
  });
});

describe('KYC-1a · D-2 / E-10 · the daily start limit and the spend decision', () => {
  it('3 starts a day: the 4th is refused; a limit of 0 (or a missing setting read as 0) refuses all', () => {
    expect([0, 1, 2].map((n) => startAllowed(n, 3))).toEqual([true, true, true]);
    expect(startAllowed(3, 3)).toBe(false);
    expect(startAllowed(0, 0)).toBe(false);
    expect(startAllowed(0, -1)).toBe(false);
  });
  it('a FREE provider always goes and costs nothing', () => {
    expect(spendDecision({ capPaise: null, pricePaise: null }, 0, false)).toEqual({ kind: 'go', paise: 0 });
  });
  it('a PAID check with a NULL price → kyc_price_unset; a NULL cap → kyc_cap_unset (never run on a guess)', () => {
    expect(spendDecision({ capPaise: null, pricePaise: null }, 0, true)).toEqual({ kind: 'refuse', reason: 'kyc_price_unset' });
    expect(spendDecision({ capPaise: null, pricePaise: 500 }, 0, true)).toEqual({ kind: 'refuse', reason: 'kyc_cap_unset' });
  });
  it('under the cap goes; reaching exactly the cap goes; past it → kyc_budget_exhausted', () => {
    expect(spendDecision({ capPaise: 1000, pricePaise: 500 }, 0, true)).toEqual({ kind: 'go', paise: 500 });
    expect(spendDecision({ capPaise: 1000, pricePaise: 500 }, 500, true)).toEqual({ kind: 'go', paise: 500 });
    expect(spendDecision({ capPaise: 1000, pricePaise: 500 }, 501, true)).toEqual({ kind: 'refuse', reason: 'kyc_budget_exhausted' });
  });
  it('the budget day is the IST day: 23:59 IST and 00:01 IST next day are different days, whatever the server zone', () => {
    expect(kycBudgetDay(new Date('2026-12-05T18:29:00Z'), 'Asia/Kolkata')).toBe('2026-12-05');
    expect(kycBudgetDay(new Date('2026-12-05T18:31:00Z'), 'Asia/Kolkata')).toBe('2026-12-06');
  });
  it('settings read as non-negative integers, else NULL', () => {
    expect([intSettingOrNull(3), intSettingOrNull('3'), intSettingOrNull(null), intSettingOrNull(-1), intSettingOrNull({}), intSettingOrNull('x')]).toEqual([3, 3, null, null, null, null]);
  });
  it('the setting keys and the check per document type', () => {
    expect(KYC_SPEND_SETTING_KEYS.maxStarts).toBe('kyc.max_ekyc_starts_per_user_per_day');
    expect(KYC_SPEND_SETTING_KEYS.price('pan')).toBe('kyc.price_paise.pan');
    expect([checkForDocType('aadhaar'), checkForDocType('pan')]).toEqual(['aadhaar_digilocker', 'pan']);
  });
});

describe('KYC-1a · E-5 / E-6 / E-7 · request shapes', () => {
  it('E-5 · the strict tokenise schema accepts the app\'s body and refuses an accountType (it stays `.strict()`)', () => {
    const body = { accountNumber: '000111222333', ifsc: 'TEST0000001', holderName: 'Test Holder', isPrimary: true };
    expect(TokeniseBankAccountSchema.safeParse(body).success).toBe(true);
    expect(TokeniseBankAccountSchema.safeParse({ ...body, accountType: 'savings' }).success).toBe(false);
  });
  it('E-7 · an eKYC start carries no name — the server uses the name on file', () => {
    // PC-56 KYC-1b (D-6): the start body carries NO Aadhaar number either — DigiLocker only. Still no name; still strict.
    expect(StartEkycSchema.safeParse({ docType: 'aadhaar' }).success).toBe(true);
    expect(StartEkycSchema.safeParse({ docType: 'aadhaar', fullName: 'Test User' }).success).toBe(false);
    expect(StartEkycSchema.safeParse({ docType: 'aadhaar', idNumber: '999999990019' }).success).toBe(false);
    expect(StartEkycSchema.safeParse({ docType: 'aadhaar', idNumber: '999999990019', fullName: 'Test User' }).success).toBe(false);
  });
  it('E-6 · a UPI add needs no vaultRef; the server derives its own from the UPI ID', () => {
    expect(CreateBankAccountSchema.safeParse({ accountKind: 'upi', upiId: 'test@upi' }).success).toBe(true);
    expect(upiVaultRef('Test@UPI')).toBe('upi:test@upi');
  });
});
