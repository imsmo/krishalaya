// modules/communication/domain/broadcast.state.ts · PURE state machine for a tenant broadcast (Law 5) — PC-56 TENANT-8e.
//
//   draft     → scheduled | queued | cancelled      (the SEND act: now → queued, at a time → scheduled; or cancel the draft)
//   scheduled → queued | cancelled | failed         (the schedule job queues it when due — or fails it, with a code, when the
//                                                    frame stopped serving, the role was retired, or it is more than an hour
//                                                    past its time (FOLLOW-8: missed_schedule); a person may cancel before)
//   queued    → sending | failed                    (the fan-out claims it; a template that stopped serving, a role
//                                                    retired, an audience that emptied → failed, with a code)
//   sending   → sent | failed
//   sent / failed / cancelled are terminal.
//
// Before 8e the machine was `queued → sending → sent` with `failed` written by nothing, and a broadcast was born queued
// (create WAS send). The canon's two acts — *Save draft* (W428 → W2841, the form chain) and *Send broadcast* (W429 →
// W2845, the mutate chain) — are two moves, and a scheduled send is the third state between them (F-21: `scheduled_at`
// is now read by a REGISTERED job). 0179's `trg_tenant_broadcasts_guard` is this same table, so a write that skips this
// file is refused by the database with 23514.
import { DomainError } from '../../../shared/errors/app-error';

export const BROADCAST_STATUSES = ['draft', 'scheduled', 'queued', 'sending', 'sent', 'failed', 'cancelled'] as const;
export type BroadcastStatus = (typeof BROADCAST_STATUSES)[number];

/** 0179's `ck_tb_failure_reason` (0266 adds `missed_schedule`). `unrecorded` = failed before 0179 kept a reason (no such row exists —
 *  `markFailed` had no caller). `missed_schedule` = the schedule job first saw it more than BROADCAST_MISSED_AFTER_MS past its time. */
export const BROADCAST_FAILURE_REASONS = ['no_template', 'no_recipients', 'role_retired', 'unrecorded', 'missed_schedule'] as const;
export type BroadcastFailureReason = (typeof BROADCAST_FAILURE_REASONS)[number];

/** PC-56 FOLLOW-8 B-2 (lead) · THE BACKLOG RULE. A scheduled broadcast is a message for a moment ("vet camp, Saturday 9am"); sent hours
 *  late it says the wrong thing at the wrong time. So a broadcast the schedule job finds MORE than 1 hour past its scheduled time is
 *  never sent: it moves `scheduled → failed` with `missed_schedule` ("missed its scheduled time; schedule it again"). Within the hour
 *  (a slow tick, a pod restart) it is sent as normal. Until FOLLOW-8 the job was refused 42501 on every tick (FOLLOW-7 S-1), so every
 *  scheduled broadcast in the database is a backlog this rule meets on the first tick after deploy. Raising it is a reviewed edit. */
export const BROADCAST_MISSED_AFTER_MS = 60 * 60_000;
/** True when `now` is more than BROADCAST_MISSED_AFTER_MS past `scheduledAt` (exactly 1 hour late is still sent). */
export function missedSchedule(scheduledAt: Date, now: Date): boolean { return now.getTime() - scheduledAt.getTime() > BROADCAST_MISSED_AFTER_MS; }

const TRANSITIONS: Record<BroadcastStatus, readonly BroadcastStatus[]> = {
  draft: ['scheduled', 'queued', 'cancelled'],
  scheduled: ['queued', 'cancelled', 'failed'],
  queued: ['sending', 'failed'],
  sending: ['sent', 'failed'],
  sent: [],
  failed: [],
  cancelled: [],
};

/** The states a PERSON acts from: send (a draft only), cancel (a draft or a scheduled broadcast). */
export const BROADCAST_ACTS = ['send', 'cancel'] as const;
export type BroadcastAct = (typeof BROADCAST_ACTS)[number];
const ACT_FROM: Record<BroadcastAct, readonly BroadcastStatus[]> = { send: ['draft'], cancel: ['draft', 'scheduled'] };

export class IllegalBroadcastTransitionError extends DomainError {
  constructor(from: BroadcastStatus, to: BroadcastStatus) {
    super('BROADCAST_ILLEGAL_TRANSITION', `Cannot move broadcast from '${from}' to '${to}'`, 409, { from, to });
  }
}
export function canTransition(from: BroadcastStatus, to: BroadcastStatus): boolean { return TRANSITIONS[from].includes(to); }
export function assertTransition(from: BroadcastStatus, to: BroadcastStatus): void { if (!canTransition(from, to)) throw new IllegalBroadcastTransitionError(from, to); }
export function actAllowedFrom(act: BroadcastAct, from: BroadcastStatus): boolean { return ACT_FROM[act].includes(from); }
export function isTerminal(s: BroadcastStatus): boolean { return TRANSITIONS[s].length === 0; }
/** A draft is the only state whose words, audience and time may change (0179 freezes them after). */
export function isEditable(s: BroadcastStatus): boolean { return s === 'draft'; }
/** Has the fan-out run — i.e. is there anything in the delivery log to count? */
export function hasFannedOut(s: BroadcastStatus): boolean { return s === 'sent'; }
export function isBroadcastStatus(s: unknown): s is BroadcastStatus { return typeof s === 'string' && (BROADCAST_STATUSES as readonly string[]).includes(s); }
