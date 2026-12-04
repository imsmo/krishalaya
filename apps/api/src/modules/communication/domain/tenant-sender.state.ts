// modules/communication/domain/tenant-sender.state.ts · PC-56 NOTIFY-1c (founder D-12, N1-B17) · THE TENANT SENDER'S STATE MACHINE (Law 5).
//
//   pending  ──(email: SES reports DKIM SUCCESS · sms: two platform operators approve, admin realm)──▶ verified
//   pending  ──(email: SES reports DKIM FAILED)──▶ failed
//   failed   ──(email: SES reports DKIM PENDING again — the tenant fixed its DNS)──▶ pending
//   verified ──(email: SES reports DKIM FAILED — the tenant broke its DNS)──▶ failed
//   pending | verified | failed ──(the admin realm's kill-switch)──▶ disabled   (terminal; a new registration starts over)
//
// WHO MAY MOVE WHAT is part of the machine: the TENANT (apps/api) moves an EMAIL sender only, and only as the provider's facts say; an SMS
// header is moved to verified only by the admin realm (Law 11 — apps/admin-api mirrors this table in its own domain file, and 0253's CHECK
// `ck_tms_sms_verified_two_people` makes it a database fact: kv_app cannot even write the approver columns).
export const SENDER_STATUSES = ['pending', 'verified', 'failed', 'disabled'] as const;
export type SenderStatus = (typeof SENDER_STATUSES)[number];
export const SENDER_CHANNELS = ['email', 'sms'] as const;
export type SenderChannel = (typeof SENDER_CHANNELS)[number];
export type SenderActor = 'provider' | 'operator';

const MOVES: Record<SenderStatus, Partial<Record<SenderStatus, readonly SenderActor[]>>> = {
  pending: { verified: ['provider', 'operator'], failed: ['provider'], disabled: ['operator'] },
  failed: { pending: ['provider'], disabled: ['operator'] },
  verified: { failed: ['provider'], disabled: ['operator'] },
  disabled: {},
};

export class IllegalSenderTransition extends Error {
  constructor(readonly from: SenderStatus, readonly to: SenderStatus, readonly actor: SenderActor, readonly channel: SenderChannel) {
    super(`tenant sender ${channel}: ${from} → ${to} is not a move the ${actor} may make`);
    this.name = 'IllegalSenderTransition';
  }
}

/** Whether `actor` may move a `channel` sender from `from` to `to`. The provider (SES DKIM) speaks for email only; an SMS header has no
 *  provider check — only operators verify it. */
export function canMoveSender(channel: SenderChannel, from: SenderStatus, to: SenderStatus, actor: SenderActor): boolean {
  if (from === to) return false;
  if (channel === 'sms' && actor === 'provider') return false;
  return (MOVES[from][to] ?? []).includes(actor);
}

export function assertSenderMove(channel: SenderChannel, from: SenderStatus, to: SenderStatus, actor: SenderActor): void {
  if (!canMoveSender(channel, from, to, actor)) throw new IllegalSenderTransition(from, to, actor, channel);
}

/** SES `DkimAttributes.Status` → the status the sender should be in (null = no change is warranted). */
export function statusFromDkim(dkim: string | null | undefined, verifiedForSending: boolean | null | undefined): SenderStatus | null {
  const d = String(dkim ?? '').toUpperCase();
  if (d === 'SUCCESS' && verifiedForSending !== false) return 'verified';
  if (d === 'FAILED') return 'failed';
  if (d === 'PENDING' || d === 'TEMPORARY_FAILURE' || d === 'NOT_STARTED') return 'pending';
  return null;
}

/** THE ROUTER'S RULE (D-12): a tenant sender is used ONLY when it is verified AND the tenant's `tenant_own_sender` flag is on. */
export function useTenantSender(s: { status: SenderStatus } | null | undefined, flagOn: boolean): boolean {
  return !!s && flagOn && s.status === 'verified';
}

/** Normalises and validates a domain a tenant registers (lowercase hostname, ≥ 2 labels; never an address, a URL or a wildcard). */
export function normaliseSenderDomain(raw: string): string | null {
  const d = String(raw ?? '').trim().toLowerCase().replace(/\.$/, '');
  return /^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(d) && d.length <= 253 ? d : null;
}
export function normaliseSmsHeader(raw: string): string | null {
  const h = String(raw ?? '').trim().toUpperCase();
  return /^[A-Z]{6}$/.test(h) ? h : null;
}
export function normaliseLocalPart(raw: string | undefined | null): string | null {
  const l = String(raw ?? 'notify').trim().toLowerCase();
  return /^[a-z0-9]([a-z0-9._-]{0,62}[a-z0-9])?$/.test(l) ? l : null;
}
