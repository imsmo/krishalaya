-- ==================================================================================================================
-- MIGRATION 0278 — PC-56 FOLLOW-23 N-2 · THE PAYOUT OWNER NOTICE CANNOT BE MUTED (F22-7).
-- (Brief `wave-reports/brief_follow23.md`; the survey is `build_follow23_notes.md` §0. Lead-applied as product owner under the founder's
-- 2026-12-06 delegation; his to confirm or reopen.)
--
-- **MONEY-ADJACENT — LAW 9, ON THE FOUNDER'S LIST (the lead signs).** One catalogue value. No money moves; no grant, no revoke, no column,
-- no CHECK, no trigger, no function, no flag, no template, no wording.
--   278.1  `notification_events.user_can_opt_out = false` for exactly ONE row, `payout.owner_replan` (0277: "a payout could not be completed
--          and must be planned again"). It tells the organisation's payout approvers / lending desk / co-op admins that a payout of the
--          organisation's money did not happen and must be planned again; a member who muted it would never learn that a farmer was not
--          paid. Like the 0253 money notices, it is now ALWAYS ON:
--            • the preferences API refuses an opt-out of it by name (NOTIFICATION_CANNOT_OPT_OUT, `PreferenceService`);
--            • the fan-out ignores an opt-out row at send time (`resolveChannels`: `event.userCanOptOut && prefs.get(ch) === false` — with
--              the flag false an existing opt-out row is never read as a suppression). Existing opt-out rows are KEPT (preference history
--              is never deleted) and ignored; their count is RAISEd as a NOTICE below.
--          `opt_out_lock_class` stays NULL on purpose: its three reasons say "about your OWN money / orders / account", and this notice is
--          about the organisation's money, not the reader's own. The preference screens print the generic locked reason for a NULL class
--          ("Safety, dispute and money notices can't be switched off"). Seed core/0007's D-10 lock list (18 codes, 0253) is unchanged.
--          Consequences, recorded (0122's rules, applied, not changed): a TENANT override of this copy is now refused
--          (`assert_security_copy_platform_only`: opt-out-locked, class not own_order); the stored v1 versions (0277) keep
--          `needs_second_person = false` — 0122 decides that at AUTHORING time and never re-derives it — so the NEXT wording takes two people.
--   278.2  SELF-CHECK (DO-block): the row exists, is locked, and is the only row this file changed (`priority` / channels as 0277 left them).
-- Seed core/0007 now carries the same value (`false`) in its own catalogue row for this code (ON CONFLICT DO NOTHING, so it never changes a
-- live row; on a database built from empty 0277 → 0278 run first). A unit spec pins the seed row and this file together.
--
-- Runner: db/scripts/migrate.js wraps this file in ONE transaction and records it in schema_migrations.
-- NEVER edit an applied migration — add a new numbered one. (0001–0277 are applied; nothing here edits them.)
--
-- REVERSAL (hand-run): UPDATE notification_events SET user_can_opt_out = true WHERE code = 'payout.owner_replan';
--   (and seed core/0007's catalogue row back to `true`).
-- ==================================================================================================================

-- ------------------------------------------------------------------------------------------------------------------
-- 278.1  ALWAYS ON
-- ------------------------------------------------------------------------------------------------------------------
UPDATE notification_events SET user_can_opt_out = false WHERE code = 'payout.owner_replan';

-- ------------------------------------------------------------------------------------------------------------------
-- 278.2  SELF-CHECK — catalogued, locked, nothing else about it changed; the kept opt-out rows are counted, never deleted
-- ------------------------------------------------------------------------------------------------------------------
DO $$
DECLARE
  e record; stale int;
BEGIN
  SELECT code, priority, default_channels::text AS ch, user_can_opt_out, opt_out_lock_class INTO e
    FROM notification_events WHERE code = 'payout.owner_replan';
  IF NOT FOUND THEN
    RAISE EXCEPTION '0278: payout.owner_replan is not catalogued (0277 must run first)';
  END IF;
  IF e.user_can_opt_out IS DISTINCT FROM false THEN
    RAISE EXCEPTION '0278: payout.owner_replan can still be muted (user_can_opt_out = %)', e.user_can_opt_out;
  END IF;
  IF e.priority IS DISTINCT FROM 'important' OR e.ch IS DISTINCT FROM '["push", "inapp"]' OR e.opt_out_lock_class IS NOT NULL THEN
    RAISE EXCEPTION '0278: payout.owner_replan changed beyond its opt-out (priority %, channels %, lock class %)', e.priority, e.ch, e.opt_out_lock_class;
  END IF;
  SELECT count(*) INTO stale FROM notification_preferences WHERE event_code = 'payout.owner_replan' AND is_enabled = false;
  RAISE NOTICE '0278: % existing opt-out row(s) name payout.owner_replan; kept and ignored at send time', stale;
END $$;
