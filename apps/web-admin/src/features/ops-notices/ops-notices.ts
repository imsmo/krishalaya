// apps/web-admin/src/features/ops-notices/ops-notices.ts · PURE model for the platform's open ops notices (PC-56 FOLLOW-2b, item 2).
// No React, no fetch → unit-tested. admin-api is the gate (ops.notices.read to see, ops.notices.manage + step-up + a reason to
// acknowledge — founder N-Q1). This model decides only how a notice is PRINTED: its kind, whose it is ("Platform" when no tenant),
// its PII-free summary keys, its age — and how a refusal is named.

export type OpsNoticeScope = 'platform' | 'tenant';
export interface OpsNotice {
  id: string; kind: string; scope: OpsNoticeScope; tenantId: string | null; organisation: string | null;
  refId: string; summary: Record<string, unknown>; createdAt: string; ageSeconds: number;
}

/** The kinds the console has a label for (0200 / 0252 / 0259's CHECK). Anything else prints its code. */
export const OPS_NOTICE_KINDS = ['setup_call_requested', 'sms_budget_80', 'sms_budget_100', 'notification_failed_final', 'order_dispute_unpausable'] as const;
export function kindKey(kind: string): string | null {
  return (OPS_NOTICE_KINDS as readonly string[]).includes(kind) ? `opsn.kind.${kind}` : null;
}

/** The summary keys 0259's ck_pon_summary admits (PII-free by CHECK), in the order they are printed. */
export const SUMMARY_KEYS = ['day', 'spentPaise', 'capPaise', 'thresholdPct', 'eventCode', 'channel', 'attempts', 'reason',
  'orderId', 'disputeId', 'orderStatus', 'tenantId', 'slotStart', 'slotEnd', 'language', 'phoneMasked'] as const;

/** One summary line: the label key and the value as stored (stringified). Unknown keys are dropped — the CHECK forbids them. */
export function summaryLines(summary: Record<string, unknown> | null | undefined): Array<{ key: string; labelKey: string; value: string }> {
  const s = summary ?? {};
  return SUMMARY_KEYS.filter((k) => s[k] !== undefined && s[k] !== null && String(s[k]) !== '')
    .map((k) => ({ key: k, labelKey: `opsn.summary.${k}`, value: String(s[k]) }));
}

/** Whose notice: the organisation's name, or the platform's own (tenant NULL). */
export function ownerLabel(n: Pick<OpsNotice, 'scope' | 'organisation' | 'tenantId'>): { key: string } | { text: string } {
  if (n.scope === 'platform' || !n.tenantId) return { key: 'opsn.owner.platform' };
  return n.organisation ? { text: n.organisation } : { text: n.tenantId };
}

/** Age, coarsest honest unit: minutes under an hour, hours under two days, then days. Negative clocks read as zero minutes. */
export function ageParts(seconds: number): { key: 'opsn.age.minutes' | 'opsn.age.hours' | 'opsn.age.days'; n: number } {
  const s = Math.max(0, Math.floor(Number.isFinite(seconds) ? seconds : 0));
  if (s < 3600) return { key: 'opsn.age.minutes', n: Math.floor(s / 60) };
  if (s < 48 * 3600) return { key: 'opsn.age.hours', n: Math.floor(s / 3600) };
  return { key: 'opsn.age.days', n: Math.floor(s / 86400) };
}

export const SCOPES = ['all', 'platform', 'tenant'] as const;
export type ScopeFilter = (typeof SCOPES)[number];
export function scopeOf(v: string | undefined): ScopeFilter {
  return (SCOPES as readonly string[]).includes(v ?? '') ? (v as ScopeFilter) : 'all';
}

/** The acknowledge refusals admin-api names → the console's sentence. */
const REFUSALS = ['ALREADY_ACKNOWLEDGED', 'NOT_FOUND', 'REASON', 'ELEVATION'] as const;
export type OpsNoticeRefusal = (typeof REFUSALS)[number] | 'GENERIC';
export function refusalKey(code: string | undefined | null): string {
  const c = String(code ?? '').toUpperCase();
  return (REFUSALS as readonly string[]).includes(c) ? `opsn.refusal.${c}` : 'opsn.refusal.GENERIC';
}
export function refusalOf(status: number, body: { code?: string } | undefined): OpsNoticeRefusal {
  if (body?.code === 'OPS_NOTICE_ALREADY_ACKNOWLEDGED') return 'ALREADY_ACKNOWLEDGED';
  if (body?.code === 'OPS_NOTICE_NOT_FOUND' || status === 404) return 'NOT_FOUND';
  if (status === 400) return 'REASON';
  if (status === 403) return 'ELEVATION';
  return 'GENERIC';
}

/** A reason the server will accept (3–300 characters after trimming) — checked here only to save a round trip. */
export function reasonOk(reason: string): boolean {
  const r = reason.trim();
  return r.length >= 3 && r.length <= 300;
}
