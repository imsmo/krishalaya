// apps/web-tenant/src/features/settings/senders.ts · PC-56 NOTIFY-1c (founder D-12) · the "Your own sender" page's pure helpers.
// The API is the judge (form refusals, the state machine, the flag); this file only maps its answers to sentences and keeps the form's key
// stable across a Retry (the same typed sender → the same Idempotency-Key, so a double submit registers once).
export const SENDER_CHANNELS = ['email', 'sms'] as const;
export type SenderChannelView = (typeof SENDER_CHANNELS)[number];
export const SENDER_STATUSES = ['pending', 'verified', 'failed', 'disabled'] as const;
export const SENDER_FAILURES = ['refused', 'unavailable', 'server', 'off'] as const;
export type SenderFailure = (typeof SENDER_FAILURES)[number];
export const SENDER_REFUSALS = ['DISPLAY_NAME_LENGTH', 'DOMAIN_INVALID', 'LOCAL_PART_INVALID', 'NOT_FOR_CHANNEL', 'HEADER_INVALID', 'CHANNEL_UNKNOWN', 'ALREADY_REGISTERED'] as const;

export function readOneOf<T extends string>(v: string | string[] | undefined, allowed: readonly T[]): T | null {
  const s = Array.isArray(v) ? v[0] : v;
  return typeof s === 'string' && (allowed as readonly string[]).includes(s) ? (s as T) : null;
}
export const statusKey = (s: string) => `senders.status.${(SENDER_STATUSES as readonly string[]).includes(s) ? s : 'pending'}`;
export const refusalKey = (code: string) => `senders.refusal.${(SENDER_REFUSALS as readonly string[]).includes(code) ? code : 'other'}`;

/** The API's answer → the page's failure. 404 with the flag code (or any 404 on the list) = the feature is not switched on for this cooperative. */
export function senderFailureOf(e: unknown): { failure: SenderFailure; codes: string[] } {
  const x = e as { status?: number; code?: string; details?: { refusals?: Array<{ code?: string }> } } | null;
  if (x?.status === 404) return { failure: 'off', codes: [] };
  if (x?.code === 'SENDER_FORM_REFUSED' || x?.status === 422) {
    const codes = (x?.details?.refusals ?? []).map((r) => String(r.code ?? '')).filter((c) => /^[A-Z_]{3,40}$/.test(c)).slice(0, 8);
    return { failure: 'refused', codes };
  }
  if (x?.code === 'SENDER_ACT_REFUSED' || x?.status === 409) return { failure: 'unavailable', codes: [] };
  return { failure: 'server', codes: [] };
}

/** The register form's key — derived from what was typed (a Retry of the same sender is the same act). */
export function senderKeyFor(i: { channel: string; displayName: string; fromDomain?: string; fromLocalPart?: string; smsHeader?: string }): string {
  const shape = [i.channel, i.displayName.trim(), (i.fromDomain ?? '').trim().toLowerCase(), (i.fromLocalPart ?? '').trim().toLowerCase(), (i.smsHeader ?? '').trim().toUpperCase()].join('|');
  let h = 0x811c9dc5;
  for (let k = 0; k < shape.length; k++) { h ^= shape.charCodeAt(k); h = Math.imul(h, 0x01000193); }
  return `tenant-sender:${(h >>> 0).toString(36)}`;
}
