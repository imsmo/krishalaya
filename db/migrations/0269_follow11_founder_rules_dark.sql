-- ==================================================================================================================
-- MIGRATION 0269 — PC-56 FOLLOW-11 · THE RULES THE FOUNDER HANDED OVER, BUILT DARK.
--   R-1  membership lapse (FOLLOW-7 S-4)          behind `membership_auto_lapse`  (NEW, seeded OFF)
--   R-2  notification retention (FOLLOW-6 N-3)    behind `notification_retention` (NEW, seeded OFF)
--   R-3  settlement statements by cycle            behind `settlement_cycles`       (0144's row, still OFF; now READ by the code)
--
-- **R-3 IS MONEY-ADJACENT — LAW 9, FOUNDER REVIEW.** With `settlement_cycles` ON for a tenant, an approved cycle close ISSUES
-- SETTLEMENT STATEMENTS (documents: settlement_statements rows, settlement_lines.statement_id links, PDFs) and the nightly kv_relay
-- statement job stands down for that tenant. No ledger row, wallet move or payout is created by any of it — statements are documents
-- only; payouts keep their own gate (0143 / 0260 / 0268). Nothing in this file grants anything on a money table.
-- (Brief `wave-reports/brief_follow11.md` §D. Lead-applied as product owner under the founder's 2026-12-06 mandate; his to confirm or reopen.)
-- Runner: db/scripts/migrate.js wraps this file in ONE transaction and records it in schema_migrations.
-- NEVER edit an applied migration — add a new numbered one. (0001–0268 are applied; nothing here edits them.)
--
-- THE FLAGS (feature_flags rows, INSERT … ON CONFLICT (key) DO NOTHING, the 0243 / 0256 / 0267 precedent; seed core/0009 carries the
-- same rows, OFF).
--   membership_auto_lapse    PLATFORM-WIDE (ON only at 100 % with no rules). apps/api MembershipLapseClock (hourly). OFF ⇒ the clock
--                            reads the flag and opens no kv_relay connection: no query on user_memberships.
--   notification_retention   PLATFORM-WIDE. db/scripts/archive-partitions.js (owner-run) drops WHOLE monthly partitions of
--                            `notifications` older than --retain-months (default 6), never the current or previous month. OFF ⇒ the
--                            step lists nothing and drops nothing. No row DELETE anywhere; kv_relay gets nothing.
--   settlement_cycles        PER TENANT (0144's row, is_enabled = false, unchanged here and asserted OFF below). ON for a tenant ⇒ cycles
--                            own that tenant's settlement lines and the nightly job skips the tenant. OFF ⇒ the nightly job runs exactly
--                            as before, and the console's close / generate actions answer SETTLEMENT_CYCLES_OFF.
--
-- THE GRANTS — to kv_relay only, each with the statement that needs it:
--   269.1  user_memberships → kv_relay   SELECT (id, tenant_id, status, current_period_end, deleted_at)
--          — UserMembershipRepository.findDueForLapse's select list and WHERE, exactly. **THIS SUPERSEDES 0195's DELIBERATE "kv_relay
--            stays off user_memberships"** with the narrowest grant the job needs: five columns, read only. NO UPDATE: the job claims as
--            kv_relay and every transition (active → past_due → expired) is written by UserMembershipService.lapse as kv_app, in the
--            organisation's own unit of work under RLS, through user-membership.state.ts (Law 5), with its notice in the outbox (Law 4).
--            The old claim's FOR UPDATE SKIP LOCKED is dropped (it needed UPDATE and was released at the claim's COMMIT, so it guarded
--            nothing; the runner's advisory lock is one tick at a time, and the transition re-reads the row FOR UPDATE as kv_app).
--            Every other table the path touches as kv_relay (feature_flags is read by FlagsService on the kv_app pool) — none.
--   No grant for R-2 (the drop is the owner's, in an owner-run script) and none for R-3 (every writer is kv_app on the unit of work).
--
-- THE COLUMNS (269.2) — settlement_cycles.last_generation_error / last_generation_error_at: no field existed. A generation pass that
--   fails (a seller's statement refused, or the cycle stalled with nobody left to statement) leaves the cycle `closing` and says why,
--   with a time; a clean pass clears both. The text is a refusal CODE and counts, never a seller's data. kv_app already holds table-level
--   UPDATE on settlement_cycles (0144), so no grant is needed.
--
-- THE NOTICES (269.3) — R-1's two transitions each send ONE notice through the outbox: `membership.past_due` and `membership.lapsed`
--   (catalogue rows here; push + in-app copy × en / hi / gu in seed core/0007, above its version backfill).
--
-- REVERSAL (hand-run; harmless while the flags are OFF, because OFF runs no statement):
--   REVOKE SELECT (id, tenant_id, status, current_period_end, deleted_at) ON user_memberships FROM kv_relay;
--   ALTER TABLE settlement_cycles DROP CONSTRAINT ck_settlement_cycle_generation_error,
--     DROP COLUMN last_generation_error, DROP COLUMN last_generation_error_at;
--   DELETE FROM feature_flags WHERE key IN ('membership_auto_lapse', 'notification_retention');   -- (and seed core/0009's rows)
--   (the two notification_events rows may stay: an event nobody emits sends nothing)
-- ==================================================================================================================

-- ------------------------------------------------------------------------------------------------------------------
-- THE FLAGS — OFF (Law 10)
-- ------------------------------------------------------------------------------------------------------------------
INSERT INTO feature_flags (key, description, is_enabled, rollout_pct, rules) VALUES
  ('membership_auto_lapse', 'PC-56 FOLLOW-11 R-1 (FOLLOW-7 S-4, Law 10): the hourly membership clock moves a membership whose current_period_end has passed active → past_due (the day after), and past_due → expired after a 7-day grace (MEMBERSHIP_GRACE_DAYS); a renewal during grace returns it to active. One notice per transition (membership.past_due / membership.lapsed). Platform-wide: ON only at 100 % with no targeting rules. OFF = the clock reads this flag and runs no query. Moves no money (no auto-charge). Migration 0269 carries the same row.', false, 100, '{}'),
  ('notification_retention', 'PC-56 FOLLOW-11 R-2 (FOLLOW-6 N-3, Law 10): db/scripts/archive-partitions.js (owner-run) drops WHOLE monthly partitions of notifications older than --retain-months (default 6) — never a row DELETE, never the current or previous month. Platform-wide: ON only at 100 % with no targeting rules. OFF = nothing is listed or dropped. Migration 0269 carries the same row.', false, 100, '{}')
ON CONFLICT (key) DO NOTHING;

-- ------------------------------------------------------------------------------------------------------------------
-- 269.1  MEMBERSHIP LAPSE (R-1) — the claim's five columns, read only
-- ------------------------------------------------------------------------------------------------------------------
GRANT SELECT (id, tenant_id, status, current_period_end, deleted_at) ON user_memberships TO kv_relay;

-- ------------------------------------------------------------------------------------------------------------------
-- 269.2  SETTLEMENT CYCLES (R-3) — a failed pass says why, with a time
-- ------------------------------------------------------------------------------------------------------------------
ALTER TABLE settlement_cycles ADD COLUMN IF NOT EXISTS last_generation_error text;
ALTER TABLE settlement_cycles ADD COLUMN IF NOT EXISTS last_generation_error_at timestamptz;
ALTER TABLE settlement_cycles DROP CONSTRAINT IF EXISTS ck_settlement_cycle_generation_error;
ALTER TABLE settlement_cycles ADD CONSTRAINT ck_settlement_cycle_generation_error CHECK (
  (last_generation_error IS NULL AND last_generation_error_at IS NULL)
  OR (last_generation_error IS NOT NULL AND last_generation_error_at IS NOT NULL AND char_length(last_generation_error) <= 300)
);
COMMENT ON COLUMN settlement_cycles.last_generation_error IS
  'PC-56 FOLLOW-11 R-3 (0269): why the last generation pass did not finish the cycle — a refusal code and counts (never a seller''s data). The cycle stays closing; the next pass resumes, or a holder of settlement.close returns it to pending_close with a reason (audited) to retry the approval. NULL after a clean pass.';
COMMENT ON COLUMN settlement_cycles.last_generation_error_at IS
  'PC-56 FOLLOW-11 R-3 (0269): when last_generation_error was recorded; NULL with it.';

-- ------------------------------------------------------------------------------------------------------------------
-- 269.3  THE MEMBERSHIP NOTICES (R-1) — catalogue; copy in seed core/0007
-- ------------------------------------------------------------------------------------------------------------------
INSERT INTO notification_events (code, default_name, priority, default_channels, user_can_opt_out, batchable) VALUES
  ('membership.past_due', 'Your membership period has ended — renew within the grace period', 'important', '["push","inapp"]', true, false),
  ('membership.lapsed',   'Your membership has lapsed', 'important', '["push","inapp"]', true, false)
ON CONFLICT (code) DO NOTHING;

-- ------------------------------------------------------------------------------------------------------------------
-- 269.4  SELF-CHECK
-- ------------------------------------------------------------------------------------------------------------------
DO $$
DECLARE
  got text[];
  flags text[];
BEGIN
  -- kv_relay on user_memberships: exactly the five SELECT columns, no table-level grant, nothing else
  SELECT array_agg(x ORDER BY x) INTO got FROM (
    SELECT a.privilege_type || '(' || col.attname || ')' AS x
      FROM pg_attribute col CROSS JOIN LATERAL aclexplode(col.attacl) a
     WHERE col.attrelid = 'user_memberships'::regclass AND col.attnum > 0 AND NOT col.attisdropped AND a.grantee = 'kv_relay'::regrole
    UNION ALL
    SELECT a.privilege_type || '(*)' FROM pg_class c CROSS JOIN LATERAL aclexplode(c.relacl) a
     WHERE c.oid = 'user_memberships'::regclass AND a.grantee = 'kv_relay'::regrole) s;
  IF got IS DISTINCT FROM ARRAY['SELECT(current_period_end)', 'SELECT(deleted_at)', 'SELECT(id)', 'SELECT(status)', 'SELECT(tenant_id)'] THEN
    RAISE EXCEPTION '0269: kv_relay privileges on user_memberships are % — expected exactly SELECT on its five claim columns', got;
  END IF;

  -- kv_relay holds no write on settlement_cycles (0248 revoked it) and gains none here
  IF has_table_privilege('kv_relay', 'settlement_cycles', 'INSERT') OR has_table_privilege('kv_relay', 'settlement_cycles', 'UPDATE')
     OR has_any_column_privilege('kv_relay', 'settlement_cycles', 'UPDATE') THEN
    RAISE EXCEPTION '0269: kv_relay may write settlement_cycles — expected none (0248)';
  END IF;

  -- the three flags this wave reads exist, OFF (Law 10)
  SELECT array_agg(key || '=' || is_enabled::text ORDER BY key) INTO flags FROM feature_flags
   WHERE key IN ('membership_auto_lapse', 'notification_retention', 'settlement_cycles') AND deleted_at IS NULL;
  IF flags IS DISTINCT FROM ARRAY['membership_auto_lapse=false', 'notification_retention=false', 'settlement_cycles=false'] THEN
    RAISE EXCEPTION '0269: the FOLLOW-11 flags are % — expected all three present and OFF', flags;
  END IF;
END $$;
