// modules/communication/gateway/sns-signature.ts · PC-56 NOTIFY-1b (N1-B4, F-10) · AMAZON SNS MESSAGE SIGNATURES.
//
// SES publishes bounces and complaints to an SNS topic, and SNS POSTs them here, unauthenticated. Trust is the message's own signature:
//   • the signing certificate is fetched ONLY from `https://sns.<region>.amazonaws.com/…pem` (a forged message naming its own
//     certificate URL is refused before any fetch) and cached by URL;
//   • the canonical string is AWS's ("Key\nValue\n" for the documented keys, in their order, per message type);
//   • SignatureVersion 1 = RSA-SHA1, 2 = RSA-SHA256; anything else is refused;
//   • the TopicArn must be the configured one (`SES_EVENTS_TOPIC_ARN`) — a validly-signed message from SOMEONE ELSE'S topic is refused.
// The fetcher is injectable (SNS_CERT_FETCHER) so the suites verify real signatures against a test key without a network call.
import { createVerify } from 'node:crypto';

export const SNS_CERT_FETCHER = Symbol('SNS_CERT_FETCHER');
export type SnsCertFetcher = (url: string) => Promise<string>;

export interface SnsMessage {
  Type: string; MessageId: string; TopicArn: string; Message: string; Timestamp: string;
  SignatureVersion: string; Signature: string; SigningCertURL: string;
  Subject?: string; Token?: string; SubscribeURL?: string;
}

export type SnsVerdict = { ok: true } | { ok: false; reason: 'unparseable' | 'bad_cert_url' | 'bad_version' | 'wrong_topic' | 'mismatch' | 'cert_unavailable' };

/** `https://sns.<region>.amazonaws.com/<anything>.pem` — and nothing else (no user info, no port, no other host). */
export function isTrustedCertUrl(raw: string): boolean {
  let u: URL;
  try { u = new URL(raw); } catch { return false; }
  return u.protocol === 'https:' && !u.username && !u.password && !u.port
    && /^sns\.[a-z0-9-]+\.amazonaws\.com(\.cn)?$/.test(u.hostname) && u.pathname.endsWith('.pem');
}

const NOTIFICATION_KEYS = ['Message', 'MessageId', 'Subject', 'Timestamp', 'TopicArn', 'Type'] as const;
const SUBSCRIPTION_KEYS = ['Message', 'MessageId', 'SubscribeURL', 'Timestamp', 'Token', 'TopicArn', 'Type'] as const;

/** AWS's canonical string-to-sign. `Subject` is included only when present (Notification). */
export function canonicalString(m: SnsMessage): string {
  const keys = m.Type === 'Notification' ? NOTIFICATION_KEYS : SUBSCRIPTION_KEYS;
  let out = '';
  for (const k of keys) {
    const v = (m as unknown as Record<string, unknown>)[k];
    if (v === undefined || v === null) continue;
    out += `${k}\n${String(v)}\n`;
  }
  return out;
}

export function parseSns(body: unknown): SnsMessage | null {
  let o: unknown = body;
  if (typeof body === 'string') { try { o = JSON.parse(body); } catch { return null; } }
  if (!o || typeof o !== 'object') return null;
  const m = o as Record<string, unknown>;
  const req = ['Type', 'MessageId', 'TopicArn', 'Message', 'Timestamp', 'SignatureVersion', 'Signature', 'SigningCertURL'];
  for (const k of req) if (typeof m[k] !== 'string') return null;
  return m as unknown as SnsMessage;
}

export class SnsVerifier {
  private readonly certs = new Map<string, string>();
  constructor(private readonly expectedTopicArn: string | null, private readonly fetchCert: SnsCertFetcher) {}

  async verify(m: SnsMessage): Promise<SnsVerdict> {
    if (!this.expectedTopicArn || m.TopicArn !== this.expectedTopicArn) return { ok: false, reason: 'wrong_topic' };
    if (!isTrustedCertUrl(m.SigningCertURL)) return { ok: false, reason: 'bad_cert_url' };
    const algo = m.SignatureVersion === '1' ? 'RSA-SHA1' : m.SignatureVersion === '2' ? 'RSA-SHA256' : null;
    if (!algo) return { ok: false, reason: 'bad_version' };
    let pem = this.certs.get(m.SigningCertURL);
    if (!pem) {
      try { pem = await this.fetchCert(m.SigningCertURL); } catch { return { ok: false, reason: 'cert_unavailable' }; }
      if (!pem || !pem.includes('-----BEGIN')) return { ok: false, reason: 'cert_unavailable' };
      this.certs.set(m.SigningCertURL, pem);
    }
    try {
      const v = createVerify(algo);
      v.update(canonicalString(m), 'utf8');
      return v.verify(pem, m.Signature, 'base64') ? { ok: true } : { ok: false, reason: 'mismatch' };
    } catch {
      return { ok: false, reason: 'mismatch' };
    }
  }
}

/** Production fetcher: HTTPS GET of a URL `isTrustedCertUrl` already accepted, with a short timeout. */
export const fetchSnsCert: SnsCertFetcher = async (url) => {
  if (!isTrustedCertUrl(url)) throw new Error('untrusted certificate url');
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), 3000);
  try {
    const res = await fetch(url, { signal: ctl.signal, redirect: 'error' });
    if (!res.ok) throw new Error(`certificate fetch ${res.status}`);
    return await res.text();
  } finally { clearTimeout(t); }
};
