// modules/identity/domain/name-match.ts · PC-56 KYC-1b (founder D-13) · IS THE BANK'S NAME FOR THIS ACCOUNT THE PERSON'S KYC NAME?
//
// RazorpayX returns the bank's registered name and a `name_match_score`, and documents NO threshold for the score. So the decision is
// ours, made server-side, and conservative:
//   • both names are NORMALISED — Unicode NFKC, case folded, punctuation and digits dropped, whitespace collapsed, honorifics removed
//     (Mr, Mrs, Ms, Miss, Dr, Shri, Smt, Sri, Kumari, Km, M/s …), initials split ("R.K." → "r k");
//   • the rule is a money_path SETTING (`kyc.bank_name_match_rule`):
//       exact_token_set (default) — the two normalised token SETS are equal (order and repetition do not matter);
//       initials_allowed           — additionally, a single-letter token on one side may stand for a word starting with that letter
//                                    on the other (one-to-one), and nothing else may differ;
//     any other value is read as exact_token_set (fail closed);
//   • a missing / empty name on EITHER side is never a match;
//   • the vendor's score is RECORDED beside the verdict and never decides anything (`decideNameMatch` ignores it on purpose).
// A mismatch is not a refusal: it is filed for a second person on the review desk. Nothing here is persisted — the bank's registered
// name lives only for the duration of this comparison.

export const NAME_MATCH_RULES = ['exact_token_set', 'initials_allowed'] as const;
export type NameMatchRule = (typeof NAME_MATCH_RULES)[number];
export const DEFAULT_NAME_MATCH_RULE: NameMatchRule = 'exact_token_set';

/** Honorifics and titles that say nothing about WHO the person is. Compared after normalisation (no dots). */
const HONORIFICS = new Set([
  'mr', 'mrs', 'ms', 'miss', 'mx', 'dr', 'prof', 'shri', 'shree', 'sri', 'smt', 'shrimati', 'kumari', 'km', 'kum', 'ms', 'master',
  'mohd', 'md', 'late', 'm/s', 'ms.',
]);

/** A setting value → the rule; anything unknown is the conservative default. */
export function nameMatchRuleOf(v: unknown): NameMatchRule {
  return typeof v === 'string' && (NAME_MATCH_RULES as readonly string[]).includes(v) ? (v as NameMatchRule) : DEFAULT_NAME_MATCH_RULE;
}

/** The comparable tokens of a name. Initials glued with dots ("R.K.") become separate letters; "M/s" is one honorific. */
export function nameTokens(raw: string | null | undefined): string[] {
  if (typeof raw !== 'string') return [];
  let s = raw.normalize('NFKC').toLowerCase();
  s = s.replace(/\bm\/s\b/g, ' ');                // "M/s" (messrs) before the slash is turned into a space
  s = s.replace(/([\p{L}])\.(?=[\p{L}])/gu, '$1 '); // "r.k.sharma" → "r k sharma"
  s = s.replace(/[^\p{L}\p{M}\s]/gu, ' ');          // punctuation, digits, symbols out
  return s.split(/\s+/).filter((t) => t.length > 0 && !HONORIFICS.has(t));
}

/** The normalised form (sorted unique tokens, single-spaced) — for display in tests and for the exact rule. */
export function normaliseName(raw: string | null | undefined): string {
  return [...new Set(nameTokens(raw))].sort().join(' ');
}

function sameSet(a: string[], b: string[]): boolean {
  const A = new Set(a), B = new Set(b);
  if (A.size !== B.size) return false;
  for (const x of A) if (!B.has(x)) return false;
  return true;
}

/** initials_allowed: full words must agree exactly; each leftover single letter pairs (one-to-one) with a leftover word it starts. */
function initialsMatch(a: string[], b: string[]): boolean {
  const A = [...new Set(a)], B = [...new Set(b)];
  const restA = A.filter((x) => !B.includes(x)), restB = B.filter((x) => !A.includes(x));
  if (restA.length !== restB.length) return false;
  if (restA.length === 0) return true;
  const used = new Set<number>();
  const pair = (initials: string[], words: string[]): boolean => {
    for (const i of initials) {
      const k = words.findIndex((w, idx) => !used.has(idx) && w.length > 1 && w.startsWith(i));
      if (k < 0) return false;
      used.add(k);
    }
    return true;
  };
  // every leftover on ONE side must be an initial, and the other side's leftovers the words they stand for
  if (restA.every((x) => x.length === 1) && restB.every((x) => x.length > 1)) return pair(restA, restB);
  if (restB.every((x) => x.length === 1) && restA.every((x) => x.length > 1)) return pair(restB, restA);
  return false;
}

export interface NameMatchVerdict { match: boolean; rule: NameMatchRule; reason: 'match' | 'name_missing' | 'tokens_differ' }

/** THE DECISION. `vendorScore` is accepted only so callers can pass it through to the record — it is deliberately never read. */
export function decideNameMatch(kycName: string | null | undefined, registeredName: string | null | undefined, rule: NameMatchRule = DEFAULT_NAME_MATCH_RULE, _vendorScore?: number | null): NameMatchVerdict {
  void _vendorScore;   // recorded by the caller, never a vote here (D-13)
  const a = nameTokens(kycName), b = nameTokens(registeredName);
  if (a.length === 0 || b.length === 0) return { match: false, rule, reason: 'name_missing' };
  const ok = rule === 'initials_allowed' ? (sameSet(a, b) || initialsMatch(a, b)) : sameSet(a, b);
  return { match: ok, rule, reason: ok ? 'match' : 'tokens_differ' };
}
