// modules/identity/__tests__/follow1e-bank-check-desk.spec.ts · PC-56 FOLLOW-1e (F-13) · the bank-check desk's bodies at the door.
// A decision note and a reveal reason under 20 characters (after trimming) are refused by the DTO — the same floor as the KYC desk's
// reveal and as the domain's `BANK_REVIEW_MIN_NOTE`. The controller uses exactly these schemas (read from its source).
import * as fs from 'node:fs';
import * as path from 'node:path';
import { BankCheckNoteSchema, BankCheckRevealSchema } from '../dto/bank-check-desk.dto';
import { BANK_REVIEW_MIN_NOTE, bankReviewRefusals } from '../domain/bank-validation.state';

const NINETEEN = 'Passbook seen today';                       // 19 characters
const TWENTY = 'Passbook seen today.';                        // 20 characters

describe('FOLLOW-1e · bank-check desk · the 20-character floor', () => {
  it('the fixtures are the lengths they claim', () => {
    expect([NINETEEN.length, TWENTY.length, BANK_REVIEW_MIN_NOTE]).toEqual([19, 20, 20]);
  });
  it('approve / reject: a note under 20 characters is refused (a one-letter note, 19 characters, 19 padded with spaces); 20 passes', () => {
    for (const note of ['x', NINETEEN, `   ${NINETEEN}   `, '                         ']) {
      const r = BankCheckNoteSchema.safeParse({ note });
      expect([note, r.success]).toEqual([note, false]);
      if (!r.success) expect([note, Object.keys(r.error.flatten().fieldErrors)]).toEqual([note, ['note']]);
    }
    expect(BankCheckNoteSchema.safeParse({ note: TWENTY })).toEqual({ success: true, data: { note: TWENTY } });
    expect(BankCheckNoteSchema.safeParse({ note: `  ${TWENTY}  ` })).toEqual({ success: true, data: { note: TWENTY } });
    expect(BankCheckNoteSchema.safeParse({ note: 'n'.repeat(501) }).success).toBe(false);
    expect(BankCheckNoteSchema.safeParse({ note: TWENTY, decision: 'approve' }).success).toBe(false);   // strict
  });
  it('reveal: a reason under 20 characters is refused; 20 passes', () => {
    for (const reason of ['x', NINETEEN, `  ${NINETEEN}  `]) expect([reason, BankCheckRevealSchema.safeParse({ reason }).success]).toEqual([reason, false]);
    expect(BankCheckRevealSchema.safeParse({ reason: TWENTY })).toEqual({ success: true, data: { reason: TWENTY } });
    expect(BankCheckRevealSchema.safeParse({}).success).toBe(false);
  });
  it('the domain still judges the words underneath (a note that passes the door but is short once runs of spaces collapse)', () => {
    const row = { status: 'name_mismatch' as const, userId: 'owner', requestedBy: 'maker' };
    expect(bankReviewRefusals(row, { userId: 'checker', canReview: true }, TWENTY)).toEqual([]);
    expect(bankReviewRefusals(row, { userId: 'checker', canReview: true }, 'Passbook      seen    ok')).toEqual(['NOTE_REQUIRED']);
    expect(bankReviewRefusals(row, { userId: 'maker', canReview: true }, TWENTY)).toEqual(['MAKER_IS_CHECKER']);
    expect(bankReviewRefusals(row, { userId: 'owner', canReview: true }, TWENTY)).toEqual(['OWN_ACCOUNT']);
  });
  it('the controller takes its bodies from these schemas (no local min(1) copy left)', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'controllers', 'v1', 'bank-checks-desk.controller.ts'), 'utf8');
    expect(src.match(/@ZodBody\(BankCheckNoteSchema\)/g)).toHaveLength(2);
    expect(src.match(/@ZodBody\(BankCheckRevealSchema\)/g)).toHaveLength(1);
    expect(src).not.toMatch(/z\.object\(|min\(1\)/);
  });
});
