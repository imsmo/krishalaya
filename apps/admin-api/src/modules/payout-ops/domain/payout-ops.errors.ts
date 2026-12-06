// apps/admin-api/src/modules/payout-ops/domain/payout-ops.errors.ts (PC-56 ADMIN-6b)
import { HttpException, HttpStatus } from '@nestjs/common';

/** A refusal on the money door. 409 rather than 400 for the same reason `SecondPersonRequiredError` is a 409: almost
 *  every refusal here is about the STATE of the batch (already decided, empty, preflight failing) rather than about a
 *  malformed request, and an operator reading 400 goes looking for a typo in their own input. */
export class InvalidPayoutOpsError extends HttpException {
  constructor(message: string) {
    super({ code: 'PAYOUT_OPS_REFUSED', message }, HttpStatus.CONFLICT);
  }
}

/** A malformed query — a bad cursor, an unparseable date, a window beyond the allowed span. Genuinely 400. */
export class InvalidPayoutQueryError extends HttpException {
  constructor(message: string) {
    super({ code: 'PAYOUT_QUERY_INVALID', message }, HttpStatus.BAD_REQUEST);
  }
}

/** PC-56 FOLLOW-12 · the batch decisions' NAMED refusals. The code is the api's own name where one exists (payout-approval.ts:
 *  PAYOUT_BATCH_NOT_PENDING, PAYOUT_BATCH_SAME_PERSON, PAYOUT_BATCH_NOTE_TOO_SHORT), so one refusal reads the same on both planes and
 *  the console maps it to one i18n key. Before this wave the platform console met 0143's CHECKs as a raw database error, or RLS as a
 *  silent "no such batch". */
export type PayoutBatchRefusal =
  | 'PAYOUT_BATCH_NOT_FOUND'
  | 'PAYOUT_BATCH_NOT_PENDING'
  | 'PAYOUT_BATCH_SAME_PERSON'
  | 'PAYOUT_BATCH_NOTE_TOO_SHORT'
  | 'PAYOUT_BATCH_PLATFORM_CANNOT_DECIDE';

const REFUSAL_STATUS: Record<PayoutBatchRefusal, HttpStatus> = {
  PAYOUT_BATCH_NOT_FOUND: HttpStatus.NOT_FOUND,
  PAYOUT_BATCH_NOT_PENDING: HttpStatus.CONFLICT,
  // 409, the realm's two-person convention (SecondPersonRequiredError): "not by you alone" is a state conflict, not an access problem.
  PAYOUT_BATCH_SAME_PERSON: HttpStatus.CONFLICT,
  PAYOUT_BATCH_NOTE_TOO_SHORT: HttpStatus.BAD_REQUEST,
  PAYOUT_BATCH_PLATFORM_CANNOT_DECIDE: HttpStatus.CONFLICT,
};

export class PayoutBatchRefusedError extends HttpException {
  constructor(public readonly code: PayoutBatchRefusal, message: string) {
    super({ code, message }, REFUSAL_STATUS[code]);
  }
}
