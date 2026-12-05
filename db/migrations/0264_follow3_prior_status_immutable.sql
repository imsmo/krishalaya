-- ==================================================================================================================
-- MIGRATION 0264 — PC-56 FOLLOW-3 G-6 · A HOLD'S MEMORY IS NOT EDITABLE — listing_moderation_orders.prior_status (0263) can no longer
-- change after the order row is inserted. One trigger function, one trigger, a self-check. No grant (kv_admin keeps its 0112 UPDATE
-- on the table; the trigger refuses this one column for every role, the owner included), no policy, no flag, no row rewritten, no money.
-- (Brief `wave-reports/brief_follow3.md` §G-6; survey `wave-reports/survey_follow3.md` §G-6. Lead-applied; the founder's to confirm.)
-- Runner: db/scripts/migrate.js wraps this file in ONE transaction and records it in schema_migrations.
-- NEVER edit an applied migration — add a new numbered one. (0001–0263 are applied; nothing here edits them.)
--
-- WHAT WAS TRUE (FOLLOW-2a NOT DONE: "kv_admin can UPDATE prior_status (no code does)"):
--   • 0263 added prior_status: on a HOLD order, the listing's status before the hold, which the desk's RELEASE restores (paused stays
--     paused). kv_admin holds UPDATE on listing_moderation_orders (0112:214), so an admin-realm statement could rewrite what a hold
--     took — and with it where the release sends the listing — after the fact, with no order and no audit row saying so.
--   • The survey checked every writer: the only statement that writes listing_moderation_orders is admin-api's INSERT
--     (moderation-queue.repository.ts insertOrder). No application code, definer, job or migration UPDATEs the table. The one UPDATE of
--     prior_status anywhere is an integration FIXTURE that plants a pre-0263 (NULL) hold as the owner; it now steps this trigger aside
--     for that one statement the same way it steps ck_lmo_prior_status aside (the 0261 owner-fixture precedent).
--
-- WHAT IS TRUE AFTER THIS FILE
--   264.1  kv_lmo_prior_status_immutable(): BEFORE UPDATE OF prior_status, when the value would change (IS DISTINCT FROM — NULL → a
--          value counts: a legacy hold's NULL is what it took, as 0263 decided, and is not back-filled), raise
--          [LMO_PRIOR_STATUS_IMMUTABLE] (23514). Every other column of the row is untouched by this file.
--   264.2  Self-check: the trigger exists, binds the function, is enabled, and fires on UPDATE of prior_status only.
--
-- REVERSAL (hand-run): DROP TRIGGER trg_lmo_prior_status_immutable ON listing_moderation_orders;
--                      DROP FUNCTION kv_lmo_prior_status_immutable();
-- ==================================================================================================================

-- ------------------------------------------------------------------------------------------------------------------
-- 264.1  THE TRIGGER
-- ------------------------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION kv_lmo_prior_status_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.prior_status IS DISTINCT FROM OLD.prior_status THEN
    RAISE EXCEPTION '[LMO_PRIOR_STATUS_IMMUTABLE] a moderation order''s prior_status is what its hold took, and never changes after the order is written (order %) — PC-56 FOLLOW-3',
      OLD.id USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
COMMENT ON FUNCTION kv_lmo_prior_status_immutable() IS
  'PC-56 FOLLOW-3 (0264): refuses any UPDATE that changes listing_moderation_orders.prior_status (0263), for every role. The release reads '
  'it to decide where a held listing goes back to, so it is written once, by the hold''s INSERT.';

DROP TRIGGER IF EXISTS trg_lmo_prior_status_immutable ON listing_moderation_orders;
CREATE TRIGGER trg_lmo_prior_status_immutable
  BEFORE UPDATE OF prior_status ON listing_moderation_orders
  FOR EACH ROW EXECUTE FUNCTION kv_lmo_prior_status_immutable();

-- ------------------------------------------------------------------------------------------------------------------
-- 264.2  SELF-CHECK
-- ------------------------------------------------------------------------------------------------------------------
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_trigger t JOIN pg_proc p ON p.oid = t.tgfoid
                  WHERE t.tgname = 'trg_lmo_prior_status_immutable' AND t.tgrelid = 'listing_moderation_orders'::regclass
                    AND p.proname = 'kv_lmo_prior_status_immutable' AND NOT t.tgisinternal AND t.tgenabled = 'O'
                    AND position('BEFORE UPDATE OF prior_status' IN pg_get_triggerdef(t.oid)) > 0) THEN
    RAISE EXCEPTION '0264: trg_lmo_prior_status_immutable does not bind kv_lmo_prior_status_immutable() BEFORE UPDATE OF prior_status';
  END IF;
END $$;
