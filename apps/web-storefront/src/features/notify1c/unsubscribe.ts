// apps/web-storefront/src/features/notify1c/unsubscribe.ts · PC-56 NOTIFY-1c (founder D-11) · the one-click unsubscribe landing page's pure
// helpers. The token from the email is opaque here (the API alone verifies its MAC); the page only checks its SHAPE before sending it on, and
// maps the API's typed refusal (400 / 410 UNSUBSCRIBE_TOKEN_REFUSED) to a sentence.
export const UNSUBSCRIBE_DONE = ['unsubscribed', 'resubscribed'] as const;
export type UnsubscribeDone = (typeof UNSUBSCRIBE_DONE)[number];
export const UNSUBSCRIBE_FAILURES = ['expired', 'invalid', 'server'] as const;
export type UnsubscribeFailure = (typeof UNSUBSCRIBE_FAILURES)[number];

const TOKEN = /^[A-Za-z0-9_-]{8,500}\.[A-Za-z0-9_-]{16,100}$/;
/** The `?t=` value when it has the token's shape, else null (a mangled link → "this link is not valid"). */
export function readToken(v: string | string[] | undefined): string | null {
  const s = Array.isArray(v) ? v[0] : v;
  return typeof s === 'string' && s.length <= 600 && TOKEN.test(s) ? s : null;
}
export function readOneOf<T extends string>(v: string | string[] | undefined, allowed: readonly T[]): T | null {
  const s = Array.isArray(v) ? v[0] : v;
  return typeof s === 'string' && (allowed as readonly string[]).includes(s) ? (s as T) : null;
}
/** The API's refusal → the page's failure: 410 = the link expired, 400 / UNSUBSCRIBE_TOKEN_REFUSED = not valid, anything else = try again. */
export function unsubscribeFailureOf(e: unknown): UnsubscribeFailure {
  const x = e as { status?: number; code?: string } | null;
  if (x?.status === 410) return 'expired';
  if (x?.status === 400 || x?.code === 'UNSUBSCRIBE_TOKEN_REFUSED') return 'invalid';
  return 'server';
}
/** Where the page sends the person after an act (the token stays in the URL: it is theirs, from their own email). */
export function unsubscribeHref(token: string | null, q: { done?: UnsubscribeDone; failure?: UnsubscribeFailure } = {}): string {
  const p = new URLSearchParams();
  if (token) p.set('t', token);
  if (q.done) p.set('done', q.done);
  if (q.failure) p.set('failure', q.failure);
  const s = p.toString();
  return s ? `/unsubscribe?${s}` : '/unsubscribe';
}
