// apps/web-tenant/src/features/kyc/bank-checks.ts · PC-56 FOLLOW-1e (F-13) · THE BANK-CHECK DESK — pure helpers (no IO).
//
// `/kyc/bank-checks`: the ₹1 checks whose registered name did not pass the organisation's name rule, waiting for a SECOND person
// (API `kyc/desk/bank-checks`, KYC-1b E-3). The queue carries no registered name and no account number (the last four digits only);
// the registered name is fetched live by a REVEAL that needs a reason, and lives only in the reviewer's page state (never a URL).
// Approve and reject need a note. The reason and the note are at least 20 characters — the API's DTO floor (FOLLOW-1e) and its domain
// `BANK_REVIEW_MIN_NOTE`; the console spec reads both from the API source. The second-person rule is its own typed refusal sentence.

export const BANK_CHECKS_HREF = '/kyc/bank-checks';
/** The API's floor for a reveal reason and a decision note (`BANK_REVIEW_MIN_NOTE`), and its ceiling (`BANK_DESK_MAX_WORDS`). */
export const MIN_BANK_WORDS = 20;
export const MAX_BANK_WORDS = 500;

/** The API's `bankReviewRefusals` codes, in its order. OWN_ACCOUNT and MAKER_IS_CHECKER are the second-person rule. */
export const BANK_REVIEW_REFUSALS = ['NO_PERMISSION', 'NOT_A_MISMATCH', 'OWN_ACCOUNT', 'MAKER_IS_CHECKER', 'NOTE_REQUIRED'] as const;
export type BankReviewRefusal = (typeof BANK_REVIEW_REFUSALS)[number];
export const SECOND_PERSON_REFUSALS: readonly BankReviewRefusal[] = ['OWN_ACCOUNT', 'MAKER_IS_CHECKER'];
/** Codes the console itself names (before or instead of the API's refusals). */
export const LOCAL_CODES = ['WORDS_TOO_SHORT', 'NOT_FOUND', 'VALIDATION', 'UNKNOWN'] as const;
export const BANK_DECISIONS = ['approve', 'reject'] as const;
export type BankDecision = (typeof BANK_DECISIONS)[number];
export const isBankDecision = (v: unknown): v is BankDecision => v === 'approve' || v === 'reject';

/** The words as the API's domain judges them: runs of whitespace collapsed, trimmed. */
export const wordsOf = (s: unknown) => String(s ?? '').replace(/\s+/g, ' ').trim();
export const wordsLongEnough = (s: unknown) => wordsOf(s).length >= MIN_BANK_WORDS;

const KNOWN = new Set<string>([...BANK_REVIEW_REFUSALS, ...LOCAL_CODES]);
/** The refusal codes a failed call answered: `details.refusals` (strings) when present, else the error's own meaning. Never free text. */
export function bankCodesFrom(code: string | null | undefined, status: number | undefined, details: unknown): string[] {
  const r = (details as { refusals?: unknown } | null | undefined)?.refusals;
  const codes = Array.isArray(r) ? r.filter((x): x is string => typeof x === 'string' && KNOWN.has(x)) : [];
  if (codes.length) return codes;
  if (code === 'BANK_VALIDATION_NOT_FOUND' || status === 404) return ['NOT_FOUND'];
  if (code === 'VALIDATION_ERROR' || status === 400) return ['VALIDATION'];
  return ['UNKNOWN'];
}
/** Codes read back from a URL — only known ones, never free text. */
export const parseBankCodes = (v: unknown) => (typeof v === 'string' ? v.split(',').filter((x) => KNOWN.has(x)).slice(0, 8) : []);
export const bankRefusalKey = (code: string) => `kyc.bank.refusal.${KNOWN.has(code) ? code : 'UNKNOWN'}`;
export const isSecondPerson = (code: string) => (SECOND_PERSON_REFUSALS as readonly string[]).includes(code);

/** The queue page's state from a failed read: the `kyc` flag off (404), not a reviewer (NO_PERMISSION / 403), or couldn't load. */
export function bankDeskState(code: string | null | undefined, status: number | undefined, details: unknown): 'notEnabled' | 'restricted' | 'error' {
  if (status === 404) return 'notEnabled';
  if (status === 403 || bankCodesFrom(code, status, details).includes('NO_PERMISSION')) return 'restricted';
  return 'error';
}

/** One queue row as the page may print it: an explicit whitelist, so a field the API ever adds (a registered name, a full account
 *  number) can never reach the markup by spreading. */
export interface BankQueueRowView { id: string; last4: string | null; kycName: string | null; typedName: string | null; score: number | null; rule: string | null; createdAt: string }
export function queueRowView(r: { validationId: string; accountLast4: string | null; kycName: string | null; holderNameTyped: string | null; nameMatchScore: number | null; nameRule: string | null; createdAt: string }): BankQueueRowView {
  const last4 = typeof r.accountLast4 === 'string' && /^\d{4}$/.test(r.accountLast4) ? r.accountLast4 : null;
  return { id: r.validationId, last4, kycName: r.kycName ?? null, typedName: r.holderNameTyped ?? null, score: typeof r.nameMatchScore === 'number' ? r.nameMatchScore : null, rule: r.nameRule ?? null, createdAt: r.createdAt };
}

/** The label keys the view reads (en / hi / gu / ar each carry every one; the console spec checks). */
export const BANK_LABEL_KEYS = [
  'kyc.bank.title', 'kyc.bank.subtitle', 'kyc.bank.rule', 'kyc.bank.secondPerson', 'kyc.bank.recorded', 'kyc.bank.back', 'kyc.bank.empty',
  'kyc.bank.col.account', 'kyc.bank.col.kycName', 'kyc.bank.col.typedName', 'kyc.bank.col.score', 'kyc.bank.col.rule', 'kyc.bank.col.asked',
  'kyc.bank.accountEnding', 'kyc.bank.dash', 'kyc.bank.registeredHidden',
  'kyc.bank.reveal.reason', 'kyc.bank.reveal.hint', 'kyc.bank.reveal.submit', 'kyc.bank.reveal.pending', 'kyc.bank.reveal.shown', 'kyc.bank.reveal.score',
  'kyc.bank.reveal.none', 'kyc.bank.reveal.once', 'kyc.bank.reveal.hide',
  'kyc.bank.decide.note', 'kyc.bank.decide.approve', 'kyc.bank.decide.reject', 'kyc.bank.decide.approveRule', 'kyc.bank.decide.rejectRule',
  'kyc.bank.done.approve', 'kyc.bank.done.reject', 'kyc.bank.failure.title',
  ...BANK_REVIEW_REFUSALS.map((c) => `kyc.bank.refusal.${c}`), ...LOCAL_CODES.map((c) => `kyc.bank.refusal.${c}`),
  'kyc.bank.state.notEnabled', 'kyc.bank.state.restricted', 'kyc.bank.state.error', 'kyc.bank.retryLoad', 'kyc.bank.deskLink',
] as const;
export type BankLabels = Record<string, string>;
/** `{name}`-style placeholders filled from `v`. */
export const fillBank = (s: string, v: Record<string, string | number> = {}) => s.replace(/\{(\w+)\}/g, (m, k: string) => (k in v ? String(v[k]) : m));

/** What a reveal answers the page: the name (once, into page state only) or the refusals by code. */
export type BankRevealResult = { ok: true; registeredName: string | null; score: number | null } | { ok: false; codes: string[] };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isCheckId = (v: unknown): v is string => typeof v === 'string' && UUID.test(v);
/** Where a decision lands: `?done=<decision>` or `?error=<codes>` — the reviewer's note never travels in a URL. */
export function decisionHref(outcome: { done: BankDecision } | { codes: string[] }): string {
  if ('done' in outcome) return `${BANK_CHECKS_HREF}?done=${outcome.done}`;
  const codes = outcome.codes.filter((c) => KNOWN.has(c));
  return `${BANK_CHECKS_HREF}?error=${encodeURIComponent((codes.length ? codes : ['UNKNOWN']).join(','))}`;
}
