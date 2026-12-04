// modules/communication/domain/unsubscribe-token.ts · PC-56 NOTIFY-1c (founder D-11, N1-B14) · THE ONE-CLICK UNSUBSCRIBE TOKEN.
//
// A promotional email carries a link (and RFC 8058 `List-Unsubscribe` headers) that stops promotional notices WITHOUT a sign-in. The link
// is a SIGNED token, not a session: `<payload>.<mac>`, where
//   • payload = base64url(JSON { v: 1, u: userId, t: tenantId | '', c: 'promotional', e: expiry (unix seconds) }) — ids only, no phone, no
//     email address, no name (the URL carries no PII; a user id is an opaque uuid);
//   • mac     = base64url(HMAC-SHA256(secret, 'kv-unsubscribe.v1.' + payload)), the secret from config (NOTIFY_UNSUBSCRIBE_SECRET, ≥ 32
//     chars in production — app-config's boot rule).
// Verification recomputes the MAC and compares in CONSTANT TIME (timingSafeEqual on equal-length digests) BEFORE the payload is parsed, so
// a tampered or unsigned token is refused without reading it; then the version, the category and the expiry are checked. Pure (no I/O).
// The same token may be presented any number of times: the act it authorises is idempotent (UnsubscribeService).
import { createHmac, timingSafeEqual } from 'node:crypto';

export const UNSUBSCRIBE_CATEGORIES = ['promotional'] as const;
export type UnsubscribeCategory = (typeof UNSUBSCRIBE_CATEGORIES)[number];
/** How long a link in an email keeps working (RFC 8058 asks that a one-click link work for a reasonable time after the send). */
export const UNSUBSCRIBE_TOKEN_TTL_DAYS = 90;
const DOMAIN = 'kv-unsubscribe.v1.';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface UnsubscribeClaims { userId: string; tenantId: string | null; category: UnsubscribeCategory; expiresAt: Date }
export type UnsubscribeVerdict =
  | { ok: true; claims: UnsubscribeClaims }
  | { ok: false; reason: 'malformed' | 'bad_signature' | 'expired' | 'unsupported' | 'unconfigured' };

const b64url = (b: Buffer) => b.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const fromB64url = (s: string) => Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
const mac = (secret: string, payload: string) => createHmac('sha256', secret).update(DOMAIN + payload).digest();

export function signUnsubscribeToken(secret: string, c: { userId: string; tenantId: string | null; category?: UnsubscribeCategory; now?: Date; ttlDays?: number }): string {
  if (!secret) throw new Error('unsubscribe secret is not configured');
  const now = c.now ?? new Date();
  const e = Math.floor(now.getTime() / 1000) + (c.ttlDays ?? UNSUBSCRIBE_TOKEN_TTL_DAYS) * 86_400;
  const payload = b64url(Buffer.from(JSON.stringify({ v: 1, u: c.userId, t: c.tenantId ?? '', c: c.category ?? 'promotional', e }), 'utf8'));
  return `${payload}.${b64url(mac(secret, payload))}`;
}

export function verifyUnsubscribeToken(secret: string, token: unknown, now: Date = new Date()): UnsubscribeVerdict {
  if (!secret) return { ok: false, reason: 'unconfigured' };
  if (typeof token !== 'string' || token.length > 600 || !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}$/.test(token)) return { ok: false, reason: 'malformed' };
  const [payload, sig] = token.split('.');
  const expected = mac(secret, payload);
  const got = fromB64url(sig);
  if (got.length !== expected.length || !timingSafeEqual(got, expected)) return { ok: false, reason: 'bad_signature' };
  let p: { v?: unknown; u?: unknown; t?: unknown; c?: unknown; e?: unknown };
  try { p = JSON.parse(fromB64url(payload).toString('utf8')); } catch { return { ok: false, reason: 'malformed' }; }
  if (p.v !== 1 || !(UNSUBSCRIBE_CATEGORIES as readonly unknown[]).includes(p.c)) return { ok: false, reason: 'unsupported' };
  if (typeof p.u !== 'string' || !UUID.test(p.u) || typeof p.t !== 'string' || (p.t !== '' && !UUID.test(p.t)) || typeof p.e !== 'number') {
    return { ok: false, reason: 'malformed' };
  }
  if (p.e * 1000 <= now.getTime()) return { ok: false, reason: 'expired' };
  return { ok: true, claims: { userId: p.u, tenantId: p.t || null, category: p.c as UnsubscribeCategory, expiresAt: new Date(p.e * 1000) } };
}

/** RFC 2369 + RFC 8058: the two headers a PROMOTIONAL email carries (and only a promotional one — `emailLinksFor`). */
export function listUnsubscribeHeaders(oneClickUrl: string): Array<{ name: string; value: string }> {
  return [
    { name: 'List-Unsubscribe', value: `<${oneClickUrl}>` },
    { name: 'List-Unsubscribe-Post', value: 'List-Unsubscribe=One-Click' },
  ];
}

export interface EmailLinkConfig { secret: string; apiBaseUrl: string; webBaseUrl: string }
export type EmailLinks =
  | { kind: 'promotional'; footerKey: 'notify.email.footer.unsubscribe'; url: string; headers: Array<{ name: string; value: string }> }
  | { kind: 'transactional'; footerKey: 'notify.email.footer.manage'; url: string; headers: [] }
  | { kind: 'transactional_unlinked'; headers: [] }
  | { kind: 'refused' };

/**
 * D-11 in one function: ONLY a promotional email gets an unsubscribe (link + headers); every other email gets a "manage notifications"
 * link to the settings page — never an unsubscribe that could not stop it. A promotional email that cannot carry a working unsubscribe
 * (no secret / no URL configured) is REFUSED (the caller records `failed · channel_unavailable`), never sent without one.
 */
export function emailLinksFor(priority: string, cfg: EmailLinkConfig, who: { userId: string; tenantId: string | null; lang: string; now?: Date }): EmailLinks {
  const api = cfg.apiBaseUrl.replace(/\/+$/, ''); const web = cfg.webBaseUrl.replace(/\/+$/, '');
  if (priority === 'promotional') {
    if (!cfg.secret || !api || !web) return { kind: 'refused' };
    const t = signUnsubscribeToken(cfg.secret, { userId: who.userId, tenantId: who.tenantId, now: who.now });
    const lang = /^[a-z]{2}$/.test(who.lang) ? who.lang : 'en';
    return {
      kind: 'promotional', footerKey: 'notify.email.footer.unsubscribe',
      url: `${web}/unsubscribe?t=${encodeURIComponent(t)}&lang=${lang}`,
      headers: listUnsubscribeHeaders(`${api}/v1/notifications/unsubscribe?t=${encodeURIComponent(t)}`),
    };
  }
  if (!web) return { kind: 'transactional_unlinked', headers: [] };
  return { kind: 'transactional', footerKey: 'notify.email.footer.manage', url: `${web}/account/preferences`, headers: [] };
}
