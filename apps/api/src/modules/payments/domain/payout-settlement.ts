// modules/payments/domain/payout-settlement.ts · PC-56 FOLLOW-21 L-1 / L-2 — EVERY SETTLEMENT LEG MIRRORS ITS RESERVATION.
//
// MONEY TERRITORY (Law 9). The ONE place that says what the wallet posts when a payout settles. The executor (`PayoutService.execute`) and
// the webhook's `settleProcessing` (and so reconciliation, which re-uses it) call `settlementLegsFor`; none of them writes a leg by hand.
//
// A payout has one of three producers (FOLLOW-20 S-1; build_follow21_notes §0 S-1), recognised ONLY from columns no application role can
// UPDATE (`idempotency_key`, `reference_type`, `reference_id`, `user_id`) plus `ledger_txn_id`, which the member producer writes in the same
// INSERT as its key. `reference_type` alone is NOT enough: a member's withdrawal carries a caller-chosen reference_type.
//   • member withdrawal (`requestPayout`): key `payout:<payouts.id>`, ledger_txn_id set. Its reservation DEBITED the member's main wallet and
//     CREDITED platform Payouts, in the payout's currency. Success: Payouts → Gateway. Failure: the exact inverse, Payouts → that wallet.
//   • loan disbursement: key `loan-disb:<run>:<application>`, reference ('loan_application', <application>). NO reservation was posted.
//   • co-op run: key `coop-run:<run>:<user>`, reference ('coop_payout_run', <run>). NO reservation was posted.
// A producer with no reservation settles with NO wallet legs (the mirror and the inverse of an empty reservation are empty); on failure its
// OWNER is told (outbox), so the owner's own flow re-plans the money. Anything not recognised is `unidentified`: it gets no legs either way,
// and platform ops are told. THE CARDINAL RULE: no outcome ever credits a user wallet unless that wallet's reservation debit is identified.
//
// Every leg is in the payout's own currency (`currency_code`, which every producer writes and no role may UPDATE) — L-1, F19-3.
import { LedgerLeg } from '../../../core/wallet/wallet.port';
import { platform, userMain, PlatformAccount } from '../../../core/wallet/account-codes';

export type PayoutProducer = 'member_withdrawal' | 'loan_disbursement' | 'coop_run' | 'unidentified';
export type SettlementOutcome = 'success' | 'failure';
/** Who re-plans the money of a payout that settles with no wallet legs (FOLLOW-15 §1: both run producers' money is the payout's tenant's). */
export type PayoutOwner = 'tenant_lending_desk' | 'coop_admin' | 'platform_ops';

/** The outbox event a payout's owner receives when it settled with no wallet legs and the owner must re-plan. No amount, no account. */
export const PAYOUT_OWNER_REPLAN_EVENT = 'payments.payout_owner_replan';

export interface SettlementPayout {
  id: string; userId: string | null; amountMinor: bigint; currencyCode: string;
  idempotencyKey: string; ledgerTxnId: string | null; referenceType: string | null; referenceId: string | null;
}

export interface SettlementPlan {
  producer: PayoutProducer;
  /** The wallet idempotency key the legs post under (unchanged keys: `payout-exec:<id>` / `payout-reverse:<id>`). */
  idempotencyKey: string;
  /** Empty = post NOTHING to the wallet. Never a single leg. */
  legs: LedgerLeg[];
  /** Set when the payout's owner must be told (a settlement with no wallet legs that the owner has to re-plan). */
  ownerNotice: { owner: PayoutOwner } | null;
}

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const LOAN_KEY = new RegExp(`^loan-disb:(${UUID}):(${UUID})$`, 'i');
const COOP_KEY = new RegExp(`^coop-run:(${UUID}):(${UUID})$`, 'i');
const same = (a: string | null | undefined, b: string | null | undefined) => !!a && !!b && a.toLowerCase() === b.toLowerCase();

/** The producer of a payout, from durable columns only. Every check must hold; otherwise `unidentified`. */
/** The columns `producerOf` reads (all durable; FOLLOW-21 S-1). */
export type ProducerColumns = Pick<SettlementPayout, 'id' | 'userId' | 'idempotencyKey' | 'ledgerTxnId' | 'referenceType' | 'referenceId'>;
export function producerOf(p: ProducerColumns): PayoutProducer {
  if (p.idempotencyKey === `payout:${p.id}` && p.ledgerTxnId !== null && !!p.userId) return 'member_withdrawal';
  const loan = LOAN_KEY.exec(p.idempotencyKey);
  if (loan && p.referenceType === 'loan_application' && same(p.referenceId, loan[2])) return 'loan_disbursement';
  const coop = COOP_KEY.exec(p.idempotencyKey);
  if (coop && p.referenceType === 'coop_payout_run' && same(p.referenceId, coop[1]) && same(p.userId, coop[2])) return 'coop_run';
  return 'unidentified';
}

const OWNER: Record<Exclude<PayoutProducer, 'member_withdrawal'>, PayoutOwner> = {
  loan_disbursement: 'tenant_lending_desk', coop_run: 'coop_admin', unidentified: 'platform_ops',
};

/** What the wallet posts when this payout settles with `outcome`. Pure. */
export function settlementLegsFor(p: SettlementPayout, outcome: SettlementOutcome): SettlementPlan {
  const producer = producerOf(p);
  const idempotencyKey = outcome === 'success' ? `payout-exec:${p.id}` : `payout-reverse:${p.id}`;
  const cur = p.currencyCode;
  if (producer === 'member_withdrawal') {
    // the reservation: userMain(user, cur) −a, platform Payouts(cur) +a
    const legs: LedgerLeg[] = outcome === 'success'
      ? [ { account: platform(PlatformAccount.Payouts, cur), amountMinor: -p.amountMinor }, { account: platform(PlatformAccount.Gateway, cur), amountMinor: p.amountMinor } ]
      : [ { account: platform(PlatformAccount.Payouts, cur), amountMinor: -p.amountMinor }, { account: userMain(p.userId as string, cur), amountMinor: p.amountMinor } ];
    return { producer, idempotencyKey, legs, ownerNotice: null };
  }
  // No reservation was posted (or none can be identified): nothing to mirror, nothing to invert. NO wallet legs, ever.
  const notify = outcome === 'failure' || producer === 'unidentified';
  return { producer, idempotencyKey, legs: [], ownerNotice: notify ? { owner: OWNER[producer] } : null };
}

/** The owner notice's payload (versioned; ids and codes only — no amount, no account, no name). PC-56 FOLLOW-22 N-1 adds, additively, the
 *  people it is for (`recipientUserIds`, resolved by `ownerReplanRecipients` (repositories/payout-owner-recipients.repository.ts) inside the settling transaction; empty for
 *  `platform_ops`, which no tenant member is). */
export function ownerReplanPayload(p: SettlementPayout, plan: SettlementPlan, o: { outcome: SettlementOutcome; failureCode: string | null; via: 'executor' | 'webhook' | 'reconciliation'; recipientUserIds?: readonly string[] }) {
  return {
    v: 1, payoutId: p.id, producer: plan.producer, owner: plan.ownerNotice?.owner ?? null, outcome: o.outcome, failureCode: o.failureCode,
    referenceType: p.referenceType, referenceId: p.referenceId, walletLegs: plan.legs.length, via: o.via,
    recipientUserIds: [...(o.recipientUserIds ?? [])],
  };
}

// ---- PC-56 FOLLOW-22 N-1 · WHO THE OWNER IS, AS PEOPLE (F21-4) ------------------------------------------------------------------------
// The notice reaches the members of the payout's tenant who can re-plan the money (FOLLOW-15 §1: a loan batch's and a co-op run's money is
// the tenant's). Resolved as kv_app UNDER RLS in the settling transaction (the T-3 way): no kv_relay grant, nothing cross-tenant.
//   • loan disbursement → every live member who EFFECTIVELY holds `payout.approve` — the tenant plane's payout-approval permission (FOLLOW-15
//     survey: it signs a loan run batch) — OR `loan.manage` — the lending desk that runs the next disbursement (PC-56 FOLLOW-23 N-1, F22-6,
//     lead-decided) — each computed exactly as `RoleCacheService.resolveFromDb` grants it, PER PERMISSION (role, plus live grants, plus an
//     active desk, minus that permission's own live denies: a deny of one never hides the other), de-duplicated, never a suspended member;
//   • co-op run → the co-operative's admins: its live, unsuspended `tenant_admin` holders (the FOLLOW-14 owners' definition);
//   • unidentified → NOBODY in the tenant. Platform ops get the FOLLOW-19 ops signal instead: one audit row (actor system) + the outbox event.
/** `permission` → the effective holders of ANY of `codes` (each code resolved on its own, then the union, de-duplicated); `role` → the live
 *  holders of that role. */
export type OwnerRecipientRule = { kind: 'permission'; codes: readonly string[] } | { kind: 'role'; code: string };
export const OWNER_RECIPIENTS: Readonly<Record<PayoutOwner, OwnerRecipientRule | null>> = {
  tenant_lending_desk: { kind: 'permission', codes: ['payout.approve', 'loan.manage'] },
  coop_admin: { kind: 'role', code: 'tenant_admin' },
  platform_ops: null,
};
/** At most this many people are told (a bound, ordered by user id so a re-delivery resolves the same list). */
export const MAX_OWNER_RECIPIENTS = 50;
/** The FOLLOW-19-shaped ops signal for a payout nobody in the tenant owns (audit action; actor system; no amount, no account). */
export const PAYOUT_OWNER_REPLAN_OPS_AUDIT = 'payout.owner_replan_escalated';

// ---- PC-56 FOLLOW-22 N-2 · THE TRUTHFUL WORD (F21-6) ---------------------------------------------------------------------------------
// A payout that failed rests at `reversed` for EVERY producer (FOLLOW-21 D-4). For a member's withdrawal that is true: the reservation was
// inverted and the money is back in the member's wallet. For a loan / co-op / unidentified payout NO wallet leg was ever posted, so nothing
// was "reversed" or "refunded": the payee simply was not paid. The surfaces read `displayStatus`, never `status`, for the word.
// No new database status: this is derived, per row, from `producerOf` (the same durable columns FOLLOW-21 settles by).
export type PayoutDisplayStatus = 'queued' | 'processing' | 'success' | 'failed' | 'reversed' | 'cancelled' | 'not_paid';
export const NOT_PAID: PayoutDisplayStatus = 'not_paid';

/** `{ displayStatus, moneyReturned }` for one payout row. Only a member withdrawal's `reversed` returned money. */
export function payoutDisplay(p: ProducerColumns & { status: string }): { displayStatus: string; moneyReturned: boolean } {
  if (p.status !== 'reversed') return { displayStatus: p.status, moneyReturned: false };
  return displayForKnownProducer(producerOf(p), p.status);
}

/** PC-56 FOLLOW-23 N-5 (F22-1) · the same word for a row whose producer the CALLER already knows by construction (a co-op run's own lines,
 *  read by `reference_type = 'coop_payout_run'`), so it need not read the columns `producerOf` checks. Only a member withdrawal's
 *  `reversed` returned money; every other producer's `reversed` reads `not_paid`; every other status is itself. */
export function displayForKnownProducer(producer: PayoutProducer, status: string): { displayStatus: string; moneyReturned: boolean } {
  if (status !== 'reversed') return { displayStatus: status, moneyReturned: false };
  return producer === 'member_withdrawal'
    ? { displayStatus: 'reversed', moneyReturned: true }
    : { displayStatus: NOT_PAID, moneyReturned: false };
}
