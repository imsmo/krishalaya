// apps/admin-api/src/modules/payout-ops/domain/payout-display.ts · PC-56 FOLLOW-23 N-3 (F22-2) — THE TRUTHFUL WORD, IN THE ADMIN REALM.
//
// MONEY-ADJACENT (Law 9): words only. A payout that failed rests at `reversed` for EVERY producer (FOLLOW-21 D-4). Only a member's own
// withdrawal had a reservation to invert, so only it "returned money"; a loan / co-op / unidentified payout that failed was simply NOT PAID
// (no wallet leg was ever posted). apps/api derives the word with `payoutDisplay` (payments/domain/payout-settlement.ts, FOLLOW-22 N-2).
// admin-api cannot import apps/api (separate app, Law 11) and no shared package carries domain code that both apps depend on
// (@krishalaya/contracts is admin-api's only shared dependency and apps/api does not depend on it), so the rule is COPIED here.
// The copy below is the api's declarations VERBATIM, in source order, between the two markers; two pin specs (apps/api
// `follow23-owner-desk.spec.ts`, admin-api `follow23-admin-word.spec.ts`) re-extract them from the api file and fail on any byte of drift.
// Regenerate with wave-reports/records-scripts/follow23/gen-display-copy.py, never by hand.
// `SettlementPayout` is carried only because `ProducerColumns` is a Pick of it; nothing here settles anything.
// ---- BEGIN COPY (byte-identical to apps/api payout-settlement.ts; pinned) ----
export type PayoutProducer = 'member_withdrawal' | 'loan_disbursement' | 'coop_run' | 'unidentified';
export interface SettlementPayout {
  id: string; userId: string | null; amountMinor: bigint; currencyCode: string;
  idempotencyKey: string; ledgerTxnId: string | null; referenceType: string | null; referenceId: string | null;
}
const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const LOAN_KEY = new RegExp(`^loan-disb:(${UUID}):(${UUID})$`, 'i');
const COOP_KEY = new RegExp(`^coop-run:(${UUID}):(${UUID})$`, 'i');
const same = (a: string | null | undefined, b: string | null | undefined) => !!a && !!b && a.toLowerCase() === b.toLowerCase();
export type ProducerColumns = Pick<SettlementPayout, 'id' | 'userId' | 'idempotencyKey' | 'ledgerTxnId' | 'referenceType' | 'referenceId'>;
export function producerOf(p: ProducerColumns): PayoutProducer {
  if (p.idempotencyKey === `payout:${p.id}` && p.ledgerTxnId !== null && !!p.userId) return 'member_withdrawal';
  const loan = LOAN_KEY.exec(p.idempotencyKey);
  if (loan && p.referenceType === 'loan_application' && same(p.referenceId, loan[2])) return 'loan_disbursement';
  const coop = COOP_KEY.exec(p.idempotencyKey);
  if (coop && p.referenceType === 'coop_payout_run' && same(p.referenceId, coop[1]) && same(p.userId, coop[2])) return 'coop_run';
  return 'unidentified';
}
export type PayoutDisplayStatus = 'queued' | 'processing' | 'success' | 'failed' | 'reversed' | 'cancelled' | 'not_paid';
export const NOT_PAID: PayoutDisplayStatus = 'not_paid';
export function payoutDisplay(p: ProducerColumns & { status: string }): { displayStatus: string; moneyReturned: boolean } {
  if (p.status !== 'reversed') return { displayStatus: p.status, moneyReturned: false };
  return displayForKnownProducer(producerOf(p), p.status);
}
export function displayForKnownProducer(producer: PayoutProducer, status: string): { displayStatus: string; moneyReturned: boolean } {
  if (status !== 'reversed') return { displayStatus: status, moneyReturned: false };
  return producer === 'member_withdrawal'
    ? { displayStatus: 'reversed', moneyReturned: true }
    : { displayStatus: NOT_PAID, moneyReturned: false };
}
// ---- END COPY ----
