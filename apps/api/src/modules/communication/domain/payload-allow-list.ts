// modules/communication/domain/payload-allow-list.ts · PC-56 NOTIFY-1a (survey F-8) — ONLY DECLARED VARIABLES LEAVE THE EVENT.
//
// `fanout()` used to persist the WHOLE domain-event payload on every `notifications.payload` row (the inbox history) and hand it to the
// notifier gateway as `data`. Harmless for ids; fatal for a secret (the delivery code sat in such a payload — F-2) and PII-adjacent for
// anything else an emitter happens to carry. Now a payload is cut down to:
//   • the event's DECLARED variables (0122 `notification_event_variables`, the authoring contract) and the `{{tokens}}` its serving bodies
//     actually use (a body is a declaration in practice: 0122 seeded the catalogue from the bodies, and the inbox re-renders the stored
//     payload, so a token the copy uses must survive) — by their top-level name;
//   • the structural keys every client reads (`v`, `deepLink`, `title`, `body` — web-tenant's inbox and the mobile push router);
//   • reference ids (`…Id`, `…Ids`) — what deep links and the module's delivery report (`deliveryReportFor`'s payload key) are made of;
// and a key shaped like a secret (otp · pin · password · secret · token · a bare `code`) is dropped unless it is itself declared.
// PURE: no I/O, unit-tested in __tests__/notify1a-payload-allow-list.spec.ts.

export const STRUCTURAL_PAYLOAD_KEYS: ReadonlySet<string> = new Set(['v', 'deepLink', 'title', 'body']);
const SECRET_WORDS: ReadonlySet<string> = new Set(['otp', 'pin', 'password', 'secret', 'token']);
const TOKEN = /\{\{\s*([a-zA-Z0-9_.]{1,64})\s*\}\}/g;

/** The words of a key: `deliveryOtp` → [delivery, otp], `reset_token` → [reset, token]. */
function wordsOf(key: string): string[] {
  return key.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase().split(/[_.\-]+/).filter(Boolean);
}
/** A key named like a secret: any word otp/pin/password/secret/token, or exactly `code` (a bare code is a one-time code). */
export function isSecretShapedKey(key: string): boolean {
  return key.toLowerCase() === 'code' || wordsOf(key).some((w) => SECRET_WORDS.has(w));
}
/** A reference id: `orderId`, `recipientUserIds`, `order_id`. */
export function isReferenceKey(key: string): boolean {
  return /(Id|Ids|_id|_ids)$/.test(key);
}
/** The top-level names `{{tokens}}` use in these texts (`{{order.no}}` → `order`). */
export function tokensIn(texts: ReadonlyArray<string | null | undefined>): Set<string> {
  const out = new Set<string>();
  for (const t of texts) for (const m of String(t ?? '').matchAll(TOKEN)) out.add(m[1].split('.')[0]);
  return out;
}

/** Cut a payload down to what the notice may carry. `declared` = variable names / tokens (dotted names count by their first segment). */
export function allowPayload(payload: Record<string, unknown>, declared: Iterable<string>): { payload: Record<string, unknown>; dropped: string[] } {
  const top = new Set<string>();
  for (const d of declared) top.add(String(d).split('.')[0]);
  const out: Record<string, unknown> = {}; const dropped: string[] = [];
  for (const [k, v] of Object.entries(payload ?? {})) {
    const keep = top.has(k) || (!isSecretShapedKey(k) && (STRUCTURAL_PAYLOAD_KEYS.has(k) || isReferenceKey(k)));
    if (keep) out[k] = v; else dropped.push(k);
  }
  return { payload: out, dropped };
}
