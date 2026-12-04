// core/auth/msg91-flow.ts · PC-56 NOTIFY-1b · MSG91's TRANSACTIONAL (template / "flow") send — the one request shape every templated,
// non-OTP SMS on the platform uses (survey N1-B1, F-4, F-12).
//
// DLT scrubs every Indian SMS against a REGISTERED template; free text is refused. So this client NEVER sends a body: it sends the
// DLT template id (`template_id`), the DLT header (`sender`), the mobile as country code + number without `+`, and the template's
// VARIABLES by name, in the template's own `{#var#}` order (the order the words declare them — `NotificationTemplate.variables`). The
// provider renders the registered wording. Nothing here logs the mobile or a variable value (a variable can be a code).
//
// THE OUTCOME IS CLASSIFIED, because the dispatch job's retry ladder depends on it (founder D-9):
//   • accepted   — HTTP 2xx and `type: success`; `message` is MSG91's request id (the DLR names it);
//   • definitive — HTTP 4xx (except 408 / 429) or a 2xx `type: error` (an invalid number, an unapproved template, a bad header …):
//                  NEVER retried;
//   • transient  — HTTP 5xx / 408 / 429, a network error, a timeout, an open breaker: thrown as `retryable` so the caller retries.
// The request shape follows MSG91's v5 flow API; the founder's account must confirm the template variable names on the MSG91 side
// match the platform's (ops owed — the build could not read the provider's live documentation).

export interface Msg91FlowConfig { authKey: string; senderId: string; baseUrl: string }
export interface Msg91FlowRequest { templateId: string; mobile: string; variables: ReadonlyArray<{ name: string; value: string }>; /** PC-56 NOTIFY-1c: a tenant's own verified DLT header (else the platform's). */ senderId?: string }
export type Msg91FlowOutcome =
  | { status: 'accepted'; requestId: string | null }
  | { status: 'rejected'; httpStatus: number; reason: 'invalid_number' | 'provider_rejected' };

/** A failure the caller may retry (5xx, 408, 429, network). Its message never carries the mobile or a variable. */
export class Msg91TransientError extends Error {
  readonly retryable = true;
  constructor(readonly httpStatus: number | null, detail: string) { super(`msg91 flow transient failure${httpStatus ? ` (${httpStatus})` : ''}: ${detail}`); this.name = 'Msg91TransientError'; }
}

/** MSG91 wants the mobile as countrycode+number with NO leading '+': "+919812345678" -> "919812345678". */
export function toMsg91Mobile(phoneE164: string): string { return phoneE164.replace(/[^\d]/g, ''); }

/** The exact JSON MSG91 receives — pure, so the unit test pins it (template id, sender, mobile without `+`, variables, NO body). */
export function msg91FlowBody(cfg: Pick<Msg91FlowConfig, 'senderId'>, req: Msg91FlowRequest): Record<string, unknown> {
  const recipient: Record<string, string> = { mobiles: toMsg91Mobile(req.mobile) };
  for (const v of req.variables) {
    if (v.name === 'mobiles') continue;   // a template variable can never overwrite the recipient
    recipient[v.name] = v.value;
  }
  return { template_id: req.templateId, sender: req.senderId || cfg.senderId, short_url: '0', recipients: [recipient] };
}

/** One HTTP call (no retry here: the caller wraps it in core/resilience and owns the ladder). */
export async function msg91FlowSend(cfg: Msg91FlowConfig, req: Msg91FlowRequest, fetchImpl: typeof fetch = fetch): Promise<Msg91FlowOutcome> {
  let res: Response;
  try {
    res = await fetchImpl(`${cfg.baseUrl.replace(/\/$/, '')}/api/v5/flow`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json', authkey: cfg.authKey },
      body: JSON.stringify(msg91FlowBody(cfg, req)),
    });
  } catch (e) {
    throw new Msg91TransientError(null, (e as Error)?.name ?? 'network');
  }
  const out = (await res.json().catch(() => ({}))) as { type?: string; message?: unknown; request_id?: unknown };
  if (res.status >= 500 || res.status === 408 || res.status === 429) throw new Msg91TransientError(res.status, 'provider unavailable');
  const text = typeof out?.message === 'string' ? out.message : '';
  if (!res.ok || out?.type === 'error') {
    return { status: 'rejected', httpStatus: res.status, reason: /mobile|number/i.test(text) ? 'invalid_number' : 'provider_rejected' };
  }
  const requestId = typeof out?.request_id === 'string' ? out.request_id : text || null;
  return { status: 'accepted', requestId };
}

/** The `{name}` slots of a `ui_messages` SMS text, IN ORDER of first appearance (the DLT `{#var#}` order of the registered wording), with
 *  their values. Used by the invite SMS, whose words live in `ui_messages` with single-brace slots. */
export function variablesInOrder(text: string, values: Record<string, string>): Array<{ name: string; value: string }> {
  const out: Array<{ name: string; value: string }> = [];
  const seen = new Set<string>();
  for (const m of text.matchAll(/\{(\w+)\}/g)) {
    const k = m[1];
    if (seen.has(k) || !(k in values)) continue;
    seen.add(k); out.push({ name: k, value: values[k] });
  }
  return out;
}
