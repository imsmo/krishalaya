// apps/admin-api/src/modules/messaging-senders-ops/domain/sender-ops.state.ts · PC-56 NOTIFY-1c (founder D-12) · the ADMIN REALM's half
// of a tenant's own sender (Law 5: transitions live here, nowhere else in this module).
//
// The tenant realm owns the provider's moves (an email domain verified by SES DKIM — apps/api tenant-sender.state.ts). This realm owns the
// OPERATOR's moves, and only those:
//   • an SMS header (the tenant's own DLT header) is verified by TWO platform operators: one REQUESTS the verification (having checked the
//     DLT paperwork), a DIFFERENT one APPROVES it (maker ≠ checker — assertSecondPerson here, ck_tms_sms_verified_two_people and
//     ck_tms_maker_ne_checker in 0253 for every future caller);
//   • any sender that is not already disabled can be DISABLED with a reason (the kill-switch): the router falls back to the platform sender
//     at the next dispatch, and a disabled sender is final (trg_tms_guard) — the tenant registers a new one.
// An email domain is never verified by an operator: the provider's DKIM result is the only evidence that the tenant controls the domain.
import { HttpException, HttpStatus } from '@nestjs/common';

export type SenderStatus = 'pending' | 'verified' | 'failed' | 'disabled';
export type SenderChannel = 'email' | 'sms';
export type OperatorAct = 'request_verify' | 'approve' | 'disable';

export interface SenderFacts { channel: SenderChannel; status: SenderStatus; verifyRequestedBy: string | null }

/** null = allowed; otherwise the refusal code the console prints. */
export function refusalFor(act: OperatorAct, s: SenderFacts): string | null {
  if (s.status === 'disabled') return 'DISABLED';
  switch (act) {
    case 'request_verify':
      if (s.channel !== 'sms') return 'EMAIL_VERIFIED_BY_PROVIDER';
      if (s.status !== 'pending') return 'NOT_PENDING';
      if (s.verifyRequestedBy) return 'ALREADY_REQUESTED';
      return null;
    case 'approve':
      if (s.channel !== 'sms') return 'EMAIL_VERIFIED_BY_PROVIDER';
      if (s.status !== 'pending') return 'NOT_PENDING';
      if (!s.verifyRequestedBy) return 'NOT_REQUESTED';
      return null;
    case 'disable':
      return null;
  }
}

/** The status an allowed act leads to. */
export function nextStatus(act: OperatorAct, s: SenderFacts): SenderStatus {
  return act === 'approve' ? 'verified' : act === 'disable' ? 'disabled' : s.status;
}

export class SenderOpsNotFoundError extends HttpException {
  constructor(id: string) { super({ code: 'SENDER_NOT_FOUND', message: `No tenant messaging sender ${id}.` }, HttpStatus.NOT_FOUND); }
}
export class SenderOpsRefusedError extends HttpException {
  constructor(act: OperatorAct, code: string) {
    super({ code: 'SENDER_ACT_REFUSED', message: `The sender cannot be moved by ${act} (${code}).`, act, refusal: code }, HttpStatus.CONFLICT);
  }
}
