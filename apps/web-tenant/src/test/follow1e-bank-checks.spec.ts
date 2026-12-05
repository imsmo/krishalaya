// apps/web-tenant/src/test/follow1e-bank-checks.spec.ts · PC-56 FOLLOW-1e (F-13) · THE BANK-CHECK DESK in the console — the helpers, the
// floors and codes read from the API's OWN source (a second copy would agree exactly once), every label in en / hi / gu / ar, the route
// and its link from the KYC desk, and the promise that the registered name never travels in a URL.
import * as fs from 'node:fs';
import * as path from 'node:path';
import { en } from '../i18n/en';
import { hi } from '../i18n/hi';
import { gu } from '../i18n/gu';
import { ar } from '../i18n/ar';
import {
  BANK_CHECKS_HREF, BANK_LABEL_KEYS, BANK_REVIEW_REFUSALS, MAX_BANK_WORDS, MIN_BANK_WORDS, SECOND_PERSON_REFUSALS, bankCodesFrom, bankDeskState,
  bankRefusalKey, decisionHref, isBankDecision, isCheckId, isSecondPerson, parseBankCodes, queueRowView, wordsLongEnough, wordsOf,
} from '../features/kyc/bank-checks';

const src = (rel: string) => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');
const api = (rel: string) => fs.readFileSync(path.join(__dirname, '../../../api/src/modules/identity', rel), 'utf8');

describe('FOLLOW-1e · bank-check desk · mirrors the API', () => {
  it('the 20-character floor and the 500 ceiling are the API\'s (domain + DTO)', () => {
    expect(api('domain/bank-validation.state.ts')).toContain(`export const BANK_REVIEW_MIN_NOTE = ${MIN_BANK_WORDS};`);
    const dto = api('dto/bank-check-desk.dto.ts');
    expect(dto).toContain(`export const BANK_DESK_MAX_WORDS = ${MAX_BANK_WORDS};`);
    expect(dto.match(/\.min\(BANK_REVIEW_MIN_NOTE\)\.max\(BANK_DESK_MAX_WORDS\)/g)).toHaveLength(2);
  });
  it('the refusal codes are the API\'s `bankReviewRefusals`, in its order; the second-person pair named', () => {
    const fn = api('domain/bank-validation.state.ts');
    const body = fn.slice(fn.indexOf('export function bankReviewRefusals'), fn.indexOf('\n}', fn.indexOf('export function bankReviewRefusals')));
    expect([...body.matchAll(/r\.push\('([A-Z_]+)'\)/g)].map((m) => m[1])).toEqual([...BANK_REVIEW_REFUSALS]);
    expect([...SECOND_PERSON_REFUSALS]).toEqual(['OWN_ACCOUNT', 'MAKER_IS_CHECKER']);
  });
});

describe('FOLLOW-1e · bank-check desk · helpers', () => {
  it('the words as the domain judges them (runs collapsed, trimmed)', () => {
    expect(wordsOf('  a   b  ')).toBe('a b');
    expect(wordsLongEnough('Passbook seen today')).toBe(false);          // 19
    expect(wordsLongEnough('Passbook seen today.')).toBe(true);          // 20
    expect(wordsLongEnough('Passbook      seen    ok      ')).toBe(false);
    expect(wordsLongEnough(undefined)).toBe(false);
  });
  it('refusal codes: details.refusals (strings) when present, else a named meaning — never free text', () => {
    expect(bankCodesFrom('BANK_VALIDATION_REVIEW_REFUSED', 422, { refusals: ['MAKER_IS_CHECKER', 'NOTE_REQUIRED', '<b>x</b>'] })).toEqual(['MAKER_IS_CHECKER', 'NOTE_REQUIRED']);
    expect(bankCodesFrom('BANK_VALIDATION_NOT_FOUND', 404, {})).toEqual(['NOT_FOUND']);
    expect(bankCodesFrom('VALIDATION_ERROR', 422, { fieldErrors: { note: ['x'] } })).toEqual(['VALIDATION']);
    expect(bankCodesFrom(undefined, 500, null)).toEqual(['UNKNOWN']);
    expect(parseBankCodes('OWN_ACCOUNT,<script>,NOTE_REQUIRED')).toEqual(['OWN_ACCOUNT', 'NOTE_REQUIRED']);
    expect(bankRefusalKey('OWN_ACCOUNT')).toBe('kyc.bank.refusal.OWN_ACCOUNT'); expect(bankRefusalKey('nope')).toBe('kyc.bank.refusal.UNKNOWN');
    expect([isSecondPerson('OWN_ACCOUNT'), isSecondPerson('MAKER_IS_CHECKER'), isSecondPerson('NOTE_REQUIRED')]).toEqual([true, true, false]);
  });
  it('page states: flag off (404) · not a reviewer (NO_PERMISSION / 403) · couldn\'t load', () => {
    expect(bankDeskState('NOT_FOUND', 404, null)).toBe('notEnabled');
    expect(bankDeskState('BANK_VALIDATION_REVIEW_REFUSED', 422, { refusals: ['NO_PERMISSION'] })).toBe('restricted');
    expect(bankDeskState('FORBIDDEN', 403, null)).toBe('restricted');
    expect(bankDeskState(undefined, 503, null)).toBe('error');
  });
  it('a queue row is a WHITELIST: a registered name or a full number the API ever adds never reaches the view', () => {
    const v = queueRowView({ validationId: 'v1', accountLast4: '7890', kycName: 'K', holderNameTyped: 'T', nameMatchScore: 61, nameRule: 'token_set', createdAt: 'c',
      registeredName: 'LEAK', accountNumber: '501234567890' } as never);
    expect(v).toEqual({ id: 'v1', last4: '7890', kycName: 'K', typedName: 'T', score: 61, rule: 'token_set', createdAt: 'c' });
    expect(queueRowView({ validationId: 'v1', accountLast4: '501234567890', kycName: null, holderNameTyped: null, nameMatchScore: null, nameRule: null, createdAt: 'c' }).last4).toBeNull();
  });
  it('where a decision lands: done, or known codes — never the note', () => {
    expect(decisionHref({ done: 'approve' })).toBe('/kyc/bank-checks?done=approve');
    expect(decisionHref({ codes: ['MAKER_IS_CHECKER', 'free text'] })).toBe('/kyc/bank-checks?error=MAKER_IS_CHECKER');
    expect(decisionHref({ codes: [] })).toBe('/kyc/bank-checks?error=UNKNOWN');
    expect([isBankDecision('approve'), isBankDecision('reject'), isBankDecision('delete')]).toEqual([true, true, false]);
    expect([isCheckId('0190a8b2-0000-7000-8000-00000000b0c1'), isCheckId('x')]).toEqual([true, false]);
  });
});

describe('FOLLOW-1e · bank-check desk · route, link, words', () => {
  it('the route exists, linked from the KYC desk (W157), and uses the SDK resource', () => {
    expect(BANK_CHECKS_HREF).toBe('/kyc/bank-checks');
    const page = src('app/kyc/bank-checks/page.tsx');
    expect(page).toContain('tenantClient().kycDesk.bankChecks.list()');
    expect(page).toContain('rows.map(queueRowView)');
    expect(src('app/people/verification/page.tsx')).toMatch(/<Link href=\{BANK_CHECKS_HREF\}[^>]*>\{t\.t\('kyc\.bank\.deskLink'\)\}<\/Link>/);
  });
  it('the registered name never travels in a URL: the reveal answers a value (no redirect), decisions redirect with codes only', () => {
    const acts = src('app/kyc/bank-checks/actions.ts');
    const reveal = acts.slice(acts.indexOf('export async function revealBankCheckAction'), acts.indexOf('export async function decideBankCheckAction'));
    expect(reveal).not.toMatch(/redirect\(/);
    expect(reveal).toContain('return { ok: true, registeredName: r.registeredName, score: r.nameMatchScore };');
    const decide = acts.slice(acts.indexOf('export async function decideBankCheckAction'));
    for (const m of decide.matchAll(/redirect\(([^;]+)\);/g)) expect(m[1]).toMatch(/^decisionHref\(/);
    expect(src('components/kyc/BankCheckReveal.tsx').replace(/^\s*\/\/.*$/gm, '')).not.toMatch(/router|location|localStorage|sessionStorage|document\.cookie|console\./);
  });
  it('every label the desk reads exists in en / hi / gu / ar (and the refusal family is complete)', () => {
    for (const k of BANK_LABEL_KEYS) for (const [n, cat] of [['en', en], ['hi', hi], ['gu', gu], ['ar', ar]] as const) expect(cat[k as keyof typeof cat] ? n : `${n} MISSING ${k}`).toBe(n);
    for (const c of BANK_REVIEW_REFUSALS) expect(BANK_LABEL_KEYS as readonly string[]).toContain(`kyc.bank.refusal.${c}`);
    expect(hi['kyc.bank.refusal.MAKER_IS_CHECKER']).not.toBe(en['kyc.bank.refusal.MAKER_IS_CHECKER']);
    expect(gu['kyc.bank.refusal.OWN_ACCOUNT']).not.toBe(en['kyc.bank.refusal.OWN_ACCOUNT']);
  });
});
