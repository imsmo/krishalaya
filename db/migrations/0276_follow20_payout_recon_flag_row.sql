-- ==================================================================================================================
-- MIGRATION 0276 — PC-56 FOLLOW-20 P-3 · THE `payout_reconciliation` FLAG ROW REACHES EVERY DATABASE (F19-6).
-- (Brief `wave-reports/brief_follow20.md`; the survey is `build_follow20_notes.md` §0.)
--
-- **MONEY TERRITORY — LAW 9, ON THE FOUNDER'S LIST (the lead signs).** FOLLOW-19 seeded `payout_reconciliation` (OFF) in seed core/0009
-- only, so a database that is migrated but not re-seeded had no row: the clock read OFF (fail closed), but the row had to be inserted by
-- hand before anyone could switch it ON. This file inserts THE SAME ROW, OFF, and nothing else:
--   • no grant, no revoke, no column, no CHECK, no trigger, no function; no table other than feature_flags is touched;
--   • INSERT … ON CONFLICT (key) DO NOTHING (the 0243 / 0274 / 0275 precedent): a database that already has the row keeps it as it is;
--   • 276.2 asserts the row exists and is OFF. The flag has never been switched ON anywhere (the product is not live), so the assert holds
--     on every database; if it ever did not, this migration aborts rather than record a state the founder did not sign.
--
-- THE FLAG (seed core/0009 carries the same row, OFF):
--   payout_reconciliation   PLATFORM-WIDE (ON only at 100 % with no rules). apps/api PayoutReconciliationClock (`payout-reconciliation`,
--                           every 15 min, core/jobs/clock-cadence.ts). OFF ⇒ the clock reads the flag FIRST and opens no kv_relay
--                           connection: no query, no provider call, nothing changes.
--
-- Runner: db/scripts/migrate.js wraps this file in ONE transaction and records it in schema_migrations.
-- NEVER edit an applied migration — add a new numbered one. (0001–0275 are applied; nothing here edits them.)
--
-- REVERSAL (hand-run; harmless while payout_reconciliation is OFF, because OFF does nothing):
--   nothing to undo in practice — the row is the seed's own row. To remove it entirely:
--   DELETE FROM feature_flags WHERE key = 'payout_reconciliation';   -- (and seed core/0009's row; the clock then reads OFF, fail closed)
-- ==================================================================================================================

-- ------------------------------------------------------------------------------------------------------------------
-- 276.1  THE FLAG — OFF (Law 10)
-- ------------------------------------------------------------------------------------------------------------------
INSERT INTO feature_flags (key, description, is_enabled, rollout_pct, rules) VALUES
  ('payout_reconciliation', 'PC-56 FOLLOW-19 R-2 (MONEY TERRITORY; Law 9): the 15-minute payout-reconciliation clock asks the payout provider, READ ONLY, about each payout resting in processing for more than 30 min, oldest first, 100 per tick. A definitive provider state settles it through the webhook''s own path (processed: success; reversed / rejected / failed / cancelled: the money goes back to the payee''s wallet exactly as the webhook does it), one audit row (actor system). queued / pending / processing at the provider: the provider id is stored if missing. Not found at the provider: nothing changes (never failed, never re-sent); one ops alert after 24 h. Anything ambiguous: nothing changes. It never creates, retries, cancels or re-sends a payout. Platform-wide: ON only at 100 % with no targeting rules. OFF = the clock reads this flag and runs no query and calls no provider. Migration 0276 carries the same row.', false, 100, '{}')
ON CONFLICT (key) DO NOTHING;

-- ------------------------------------------------------------------------------------------------------------------
-- 276.2  SELF-CHECK — the row exists and is OFF
-- ------------------------------------------------------------------------------------------------------------------
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM feature_flags WHERE key = 'payout_reconciliation' AND is_enabled = false) THEN
    RAISE EXCEPTION '0276: payout_reconciliation must exist and be OFF';
  END IF;
END $$;
