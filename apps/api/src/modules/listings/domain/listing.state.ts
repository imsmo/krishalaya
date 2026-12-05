// modules/listings/domain/listing.state.ts
// THE listing state machine. The ONLY place status transitions are defined
// (CLAUDE.md Law 5). Pure TS, zero framework imports, 100% branch-tested.
import { IllegalListingTransitionError } from './listing.errors';

export const LISTING_STATUSES = [
  'draft', 'pending_approval', 'published', 'paused',
  // PC-56 ADMIN-5f. `held` is a PLATFORM moderation hold (W090), added to `listing_status` by 0112. It is distinct
  // from `hidden`, which is the SELLER's own choice: a hold is temporary, imposed, reversible, and carries a 4-hour
  // SLA because the produce underneath it is perishable and priced by the hour. W090's whole argument is "hold fast,
  // remove slow — a held listing is reversible, a wrong removal costs a farmer income", and collapsing the two states
  // would lose the distinction between a seller pausing their own sale and the platform stopping it.
  'held',
  // PC-56 TENANT-11a (F-7, 0186). The produce is UNDER AUCTION: it cannot be bought directly (isPurchasable is published
  // only) and the seller cannot pause, hide or archive it from under the bidders. Only the auction moves it on — back to
  // published (cancel / lapse / failed reserve) or to sold_out (settlement consumes the lot).
  'reserved_auction',
  'sold_out', 'expired', 'rejected', 'hidden', 'archived',
] as const;
export type ListingStatus = (typeof LISTING_STATUSES)[number];

/** Allowed transitions. Anything not listed is rejected by the database of truth. */
const TRANSITIONS: Readonly<Record<ListingStatus, readonly ListingStatus[]>> = Object.freeze({
  draft:            ['pending_approval', 'published', 'archived'],
  pending_approval: ['published', 'rejected', 'draft'],
  published:        ['paused', 'sold_out', 'expired', 'hidden', 'held', 'archived', 'reserved_auction'],
  reserved_auction: ['published', 'sold_out'],
  paused:           ['published', 'held', 'archived'],
  // A hold RELEASES to published (the ordinary outcome — most holds are wrong, by design) or ends in archived, which
  // is how a removal terminates. It deliberately cannot go to `hidden`: hidden is the seller's state and moving a
  // listing there would disguise a platform action as the seller's own decision.
  // PC-56 FOLLOW-2a (H-Q1, 0263): the desk's release restores the status the hold TOOK, so a hold placed on a paused listing releases
  // to `paused`. `held → paused` is a DESK-ONLY edge and is deliberately NOT in this (the seller's) map: the desk lives in admin-api
  // (moderation-queue/domain/listing-hold.ts releaseTo), and 0263's trigger refuses `held → paused` exactly like `held → published`
  // unless the transaction named the moderation path. Adding it here would hand a seller a `held → paused → published` escape.
  held:             ['published', 'archived'],
  rejected:         ['draft', 'archived'],
  sold_out:         ['archived', 'published'], // re-list after restock
  expired:          ['published', 'archived'],
  hidden:           ['published', 'archived'],
  archived:         [],
});

/**
 * PC-56 FOLLOW-1b (founder D-1 / Q-T1) — WHO MAY MOVE A LISTING BACK TO `published`.
 * The machine above says which EDGES exist; it cannot say whose hand moves them. Two of the edges into `published` belong to the
 * platform, never to the seller:
 *   • `held → published` is the moderation desk's RELEASE (admin-api, listing-moderation.service) — a seller lifting a platform hold
 *     would make the hold meaningless;
 *   • `reserved_auction → published` is the AUCTION's (cancel, no sale, failed reserve, or a settlement leaving stock) — a seller
 *     taking a lot out from under the bidders leaves deposits held over a lot no longer on offer, and the settlement then fails.
 * The seller's verbs (`publish`, `repost`) refuse both BY NAME (LISTING_HELD_BY_PLATFORM / LISTING_IN_AUCTION). The database is
 * the guarantee: 0258's trigger refuses either edge unless the moderation or auction path set `krishalaya.listing_release` in
 * its own transaction.
 */
export const PLATFORM_OWNED_STATUSES: ReadonlySet<ListingStatus> = new Set(['held', 'reserved_auction']);
/** The statuses a SELLER may relaunch with `repost` (a fresh window). Anything else is refused. */
export const SELLER_RELAUNCHABLE: ReadonlySet<ListingStatus> = new Set(['expired', 'sold_out', 'hidden', 'paused']);

/** Terminal statuses cannot transition out (except as listed). */
export const TERMINAL_STATUSES: ReadonlySet<ListingStatus> = new Set(['archived']);

export function canTransition(from: ListingStatus, to: ListingStatus): boolean {
  return TRANSITIONS[from]?.includes(to) ?? false;
}
export function assertTransition(from: ListingStatus, to: ListingStatus): void {
  if (!canTransition(from, to)) throw new IllegalListingTransitionError(from, to);
}
export function allowedNext(from: ListingStatus): readonly ListingStatus[] {
  return TRANSITIONS[from] ?? [];
}
/** Statuses a buyer can transact against. */
export function isPurchasable(status: ListingStatus): boolean {
  return status === 'published';
}
