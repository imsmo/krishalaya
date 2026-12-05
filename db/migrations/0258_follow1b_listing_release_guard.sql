-- ==================================================================================================================
-- MIGRATION 0258 — PC-56 FOLLOW-1b · THE SELLER VERBS (a seller never releases a platform hold, and never takes a lot out of a
-- live auction).
-- Runner: db/scripts/migrate.js wraps this file in ONE transaction and records it in schema_migrations.
-- NEVER edit an applied migration — add a new numbered one. (0001–0257 are applied; nothing here edits them.)
-- Touches NO wallet / ledger table, adds NO money movement, switches NO flag, rewrites NO row. It only ever REFUSES MORE.
-- MONEY-ADJACENT (auction deposits ride on `reserved_auction`), so it is listed for the founder's review with FOLLOW-1b.
-- ==================================================================================================================
--
-- FOUNDER DOOR (2026-12-05, lead-applied under his standing mandate; his to confirm or reopen):
--   D-1 (Q-T1) A seller never releases a platform hold and never takes a lot out of a live auction. `held` leaves only through the
--       moderation path; `reserved_auction` leaves only through the auction paths (settle, cancel, or no sale).
--
-- WHAT WAS TRUE (survey_follow1.md C-4 / F-3; verified in code by the builder):
--   • The listing machine (apps/api … listings/domain/listing.state.ts) allows `held → published` (the desk's release) and
--     `reserved_auction → published` (the auction's cancel / no sale / partial settlement). Nothing said WHOSE hand moves them, so
--     the seller's own `publish` refused only `pending_approval` and `repost` refused nothing the machine allowed: a seller could
--     lift a platform hold, or pull a lot out from under its bidders — after which the settlement's consumeForAuction throws on a
--     `published` lot and a settlement with deposits fails.
--   • There was no trigger on `listings` at all.
--
-- WHAT IS TRUE AFTER THIS FILE:
--   258.1  `kv_listing_release_guard()` + `trg_listing_release_guard` — BEFORE UPDATE OF status ON listings, FOR EACH ROW, only when
--          the row moves from `held` or `reserved_auction` to `published`. It refuses (ERRCODE 23514, named messages) unless the
--          writing TRANSACTION has named the platform path that owns the edge:
--            • held → published              needs  krishalaya.listing_release = 'moderation'   ([LISTING_HELD_BY_PLATFORM])
--            • reserved_auction → published  needs  krishalaya.listing_release = 'auction'      ([LISTING_IN_AUCTION])
--          The setting is set with set_config(…, true) — transaction-local — by exactly these writers, each clearing it again
--          straight after its one statement:
--            • admin-api ModerationQueueRepository.applyRelease (the desk's RELEASE)                     → 'moderation'
--            • apps/api ListingService.releaseFromAuctionInTx (auction cancel / decline / lapse / failed reserve) → 'auction'
--            • apps/api ListingService.consumeForAuctionInTx (a settlement that leaves stock re-publishes it)    → 'auction'
--          Every other edge is untouched: a hold still ends in `archived` (removal, 0245's erasure), an auction still ends a lot in
--          `sold_out`, and `sold_out → published` (restock, a cancelled order's release) is not a platform state.
--          WHAT THIS IS NOT: a privilege boundary. Any role can set a custom setting, so a writer that names a path it is not is
--          not stopped here. What it stops is the ACCIDENTAL release — a seller verb, a new code path, a hand-run UPDATE — which
--          now has to say, in its own transaction, that it is the desk or the auction. The service guard (the entity) refuses the
--          seller by name; this is the net under it ("a gate that lives in one method is one query away from gone").
--   258.2  PREFLIGHT NOTICE (D-16: count, rewrite nothing): how many listings sit in `held` and in `reserved_auction` today.
--
-- REVERSAL (hand-run):
--   DROP TRIGGER trg_listing_release_guard ON listings; DROP FUNCTION kv_listing_release_guard();
-- ==================================================================================================================

-- ------------------------------------------------------------------------------------------------------------------
-- 258.1  THE GUARD — the two platform edges into `published` need their path named in the writing transaction
-- ------------------------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION kv_listing_release_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  via text := COALESCE(current_setting('krishalaya.listing_release', true), '');
BEGIN
  IF OLD.status = 'held' AND NEW.status = 'published' AND via <> 'moderation' THEN
    RAISE EXCEPTION '[LISTING_HELD_BY_PLATFORM] listing % is held by the platform''s moderation desk — only the desk releases a hold (krishalaya.listing_release = moderation) — PC-56 FOLLOW-1b', OLD.id
      USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.status = 'reserved_auction' AND NEW.status = 'published' AND via <> 'auction' THEN
    RAISE EXCEPTION '[LISTING_IN_AUCTION] listing % is under auction — only the auction (settle, cancel, no sale) puts it back on sale (krishalaya.listing_release = auction) — PC-56 FOLLOW-1b', OLD.id
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
COMMENT ON FUNCTION kv_listing_release_guard() IS
  'PC-56 FOLLOW-1b (0258, founder D-1): refuses held -> published unless the transaction set krishalaya.listing_release = ''moderation'' (admin-api desk release) and reserved_auction -> published unless it set ''auction'' (the auction''s cancel / no-sale / partial-settlement paths). ERRCODE 23514. Not a privilege boundary: it makes every release name its path.';

DROP TRIGGER IF EXISTS trg_listing_release_guard ON listings;
CREATE TRIGGER trg_listing_release_guard
  BEFORE UPDATE OF status ON listings
  FOR EACH ROW
  WHEN (OLD.status IN ('held', 'reserved_auction') AND NEW.status = 'published')
  EXECUTE FUNCTION kv_listing_release_guard();

-- Assertions: the trigger binds the function on listings, and both refusals are in the body.
DO $$
DECLARE body text := pg_get_functiondef('kv_listing_release_guard()'::regprocedure);
BEGIN
  IF position('LISTING_HELD_BY_PLATFORM' IN body) = 0 OR position('LISTING_IN_AUCTION' IN body) = 0 THEN
    RAISE EXCEPTION '0258: the two refusals did not land in kv_listing_release_guard()';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_trigger t JOIN pg_proc p ON p.oid = t.tgfoid
                  WHERE t.tgname = 'trg_listing_release_guard' AND t.tgrelid = 'listings'::regclass
                    AND p.proname = 'kv_listing_release_guard' AND NOT t.tgisinternal AND t.tgenabled = 'O') THEN
    RAISE EXCEPTION '0258: trg_listing_release_guard does not bind kv_listing_release_guard() on listings';
  END IF;
END $$;

-- ------------------------------------------------------------------------------------------------------------------
-- 258.2  PREFLIGHT NOTICE — what sits in the two platform states today (counted; NOTHING rewritten, D-16)
-- ------------------------------------------------------------------------------------------------------------------
DO $$
DECLARE n_held int; n_auction int;
BEGIN
  SELECT count(*) INTO n_held    FROM listings WHERE status = 'held'             AND deleted_at IS NULL;
  SELECT count(*) INTO n_auction FROM listings WHERE status = 'reserved_auction' AND deleted_at IS NULL;
  RAISE NOTICE '0258 (FOLLOW-1b): % listing(s) held by the platform (released only by the moderation desk from now on); % listing(s) under auction (moved on only by the auction). NOT rewritten.',
    n_held, n_auction;
END $$;
