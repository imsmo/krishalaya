-- ==================================================================================================================
-- MIGRATION 0263 — PC-56 FOLLOW-2a (survey item 4; the brief names the file follow2b) · A HOLD GIVES BACK WHAT IT TOOK —
-- a platform hold records the listing's status from before the hold, and the release restores it (a paused listing goes
-- back to paused, never on sale). The 0258 guard now also covers `held → paused`, under the same `moderation` path.
-- One nullable column, one CHECK (NOT VALID: new rows only), one function re-created behind a body-guard, one trigger
-- re-created with a wider WHEN, a preflight NOTICE. No grant, no policy, no flag, no row rewritten, no money.
-- (H-Q1 = yes, lead-applied 2026-12-05 under the founder's standing mandate; his to confirm or reopen. Survey
-- `wave-reports/survey_follow2.md` §4 (+ §7 P4); brief `wave-reports/brief_follow2a.md` §D.)
-- Runner: db/scripts/migrate.js wraps this file in ONE transaction and records it in schema_migrations.
-- NEVER edit an applied migration — add a new numbered one. (0001–0262 are applied; nothing here edits them. 263.2
-- RE-CREATES 0258's `kv_listing_release_guard()` after asserting 0258's body is what is live — the 0257/0260 pattern.)
--
-- WHAT WAS TRUE (survey §4):
--   • A hold may be placed on `published` OR `paused` (admin-api listing-hold.ts HOLDABLE_FROM; listing.state.ts paused → held),
--     but the release always wrote `status = 'published'` (moderation-queue.repository.ts applyRelease). A seller who had paused
--     a listing (out of stock, wrong price) was put back on sale by the platform. Nothing recorded the pre-hold status.
--   • 0258's trigger fired only for `→ published`: `held → paused` was not guarded in the database.
--
-- WHAT IS TRUE AFTER THIS FILE
--   263.1  listing_moderation_orders.prior_status listing_status NULL — the listing's status at the moment of a HOLD.
--          ck_lmo_prior_status (NOT VALID — legacy rows are not judged, new and updated rows are): a `hold` order carries
--          `published` or `paused`; any other action carries NULL. Legacy holds keep NULL, which the release reads as
--          `published` (today's behaviour, unchanged for them).
--   263.2  kv_listing_release_guard() re-created (body-guarded against 0258): `held → published` OR `held → paused` needs
--          krishalaya.listing_release = 'moderation' ([LISTING_HELD_BY_PLATFORM], 23514); `reserved_auction → published`
--          still needs 'auction' ([LISTING_IN_AUCTION]). trg_listing_release_guard's WHEN widened to match. Without this a
--          `held → paused` edge (the desk's new release) would hand a seller a `held → paused → published` escape.
--          Still NOT a privilege boundary (0258's own note): it makes every release name its path.
--   263.3  Preflight NOTICE: how many listings are held today and how many of their hold orders carry no prior status.
--
-- kv_admin already holds INSERT on listing_moderation_orders (0112:214) — no grant is needed or given.
--
-- REVERSAL (hand-run; revert admin-api FOLLOW-2a first): re-run 0258's 258.1 body + trigger by hand;
--   ALTER TABLE listing_moderation_orders DROP CONSTRAINT ck_lmo_prior_status, DROP COLUMN prior_status;
-- ==================================================================================================================

-- ------------------------------------------------------------------------------------------------------------------
-- 263.1  THE HOLD REMEMBERS WHAT IT TOOK
-- ------------------------------------------------------------------------------------------------------------------
ALTER TABLE listing_moderation_orders ADD COLUMN IF NOT EXISTS prior_status listing_status;
COMMENT ON COLUMN listing_moderation_orders.prior_status IS
  'PC-56 FOLLOW-2a (0263, H-Q1): on a HOLD order, the listing status from before the hold (published or paused). The desk''s '
  'release restores it; NULL (a hold placed before 0263) releases to published. NULL on every other action.';
ALTER TABLE listing_moderation_orders DROP CONSTRAINT IF EXISTS ck_lmo_prior_status;
-- Written with a CASE (not `a AND x IN (…) OR …`): a NULL prior_status on a hold must make the CHECK FALSE, and `NULL IN (…)` is NULL,
-- which a CHECK lets through.
ALTER TABLE listing_moderation_orders ADD CONSTRAINT ck_lmo_prior_status CHECK (
  CASE WHEN action = 'hold' THEN prior_status IS NOT NULL AND prior_status IN ('published', 'paused') ELSE prior_status IS NULL END
) NOT VALID;

-- ------------------------------------------------------------------------------------------------------------------
-- 263.2  THE GUARD COVERS held → paused (body-guarded against 0258)
-- ------------------------------------------------------------------------------------------------------------------
DO $$
DECLARE body text := pg_get_functiondef('kv_listing_release_guard()'::regprocedure);
BEGIN
  IF position('IF OLD.status = ''held'' AND NEW.status = ''published'' AND via <> ''moderation'' THEN' IN body) = 0
     OR position('IF OLD.status = ''reserved_auction'' AND NEW.status = ''published'' AND via <> ''auction'' THEN' IN body) = 0
     OR position('LISTING_HELD_BY_PLATFORM' IN body) = 0
     OR position('LISTING_IN_AUCTION' IN body) = 0
     OR position('''paused''' IN body) > 0 THEN
    RAISE EXCEPTION '0263: kv_listing_release_guard() is no longer 0258''s body — re-derive 263.2 by hand';
  END IF;
END $$;

CREATE OR REPLACE FUNCTION kv_listing_release_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  via text := COALESCE(current_setting('krishalaya.listing_release', true), '');
BEGIN
  -- 0263: a hold leaves to `published` OR back to `paused` (the status it took, H-Q1) — both are the desk's release.
  IF OLD.status = 'held' AND NEW.status IN ('published', 'paused') AND via <> 'moderation' THEN
    RAISE EXCEPTION '[LISTING_HELD_BY_PLATFORM] listing % is held by the platform''s moderation desk — only the desk releases a hold (krishalaya.listing_release = moderation) — PC-56 FOLLOW-1b / FOLLOW-2a (0263)', OLD.id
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
  'PC-56 FOLLOW-1b (0258, founder D-1) + FOLLOW-2a (0263, H-Q1): refuses held -> published and held -> paused unless the transaction set krishalaya.listing_release = ''moderation'' (admin-api desk release, which restores the pre-hold status) and reserved_auction -> published unless it set ''auction''. ERRCODE 23514. Not a privilege boundary: it makes every release name its path.';

DROP TRIGGER IF EXISTS trg_listing_release_guard ON listings;
CREATE TRIGGER trg_listing_release_guard
  BEFORE UPDATE OF status ON listings
  FOR EACH ROW
  WHEN ((OLD.status = 'held' AND NEW.status IN ('published', 'paused'))
        OR (OLD.status = 'reserved_auction' AND NEW.status = 'published'))
  EXECUTE FUNCTION kv_listing_release_guard();

DO $$
DECLARE body text := pg_get_functiondef('kv_listing_release_guard()'::regprocedure);
BEGIN
  IF position('NEW.status IN (''published'', ''paused'') AND via <> ''moderation''' IN body) = 0
     OR position('LISTING_IN_AUCTION' IN body) = 0 THEN
    RAISE EXCEPTION '0263: the widened refusal did not land in kv_listing_release_guard()';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_trigger t JOIN pg_proc p ON p.oid = t.tgfoid
                  WHERE t.tgname = 'trg_listing_release_guard' AND t.tgrelid = 'listings'::regclass
                    AND p.proname = 'kv_listing_release_guard' AND NOT t.tgisinternal AND t.tgenabled = 'O'
                    AND position('paused' IN pg_get_triggerdef(t.oid)) > 0) THEN
    RAISE EXCEPTION '0263: trg_listing_release_guard does not bind kv_listing_release_guard() with the widened WHEN';
  END IF;
END $$;

-- ------------------------------------------------------------------------------------------------------------------
-- 263.3  PREFLIGHT NOTICE (D-16: count, rewrite nothing)
-- ------------------------------------------------------------------------------------------------------------------
DO $$
DECLARE n_held int; n_legacy int;
BEGIN
  SELECT count(*) INTO n_held FROM listings WHERE status = 'held' AND deleted_at IS NULL;
  SELECT count(*) INTO n_legacy FROM listings l JOIN listing_moderation_orders o ON o.id = l.hold_order_id
   WHERE l.status = 'held' AND l.deleted_at IS NULL AND o.prior_status IS NULL;
  RAISE NOTICE '0263 (FOLLOW-2a): % listing(s) held today; % of them carry a hold placed before 0263 (no prior status) and will release to published, as before. NOT rewritten.',
    n_held, n_legacy;
END $$;
