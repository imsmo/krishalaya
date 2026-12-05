-- ==================================================================================================================
-- MIGRATION 0266 — PC-56 FOLLOW-8 B-2 · A SCHEDULED BROADCAST THAT MISSED ITS TIME SAYS SO — tenant_broadcasts.failure_reason gains
-- one code, `missed_schedule`. One CHECK widened, a comment, a self-check. NO GRANT (kv_relay keeps exactly 0179's UPDATE columns;
-- the self-check below proves it), no policy, no trigger change, no flag, no row rewritten, no money.
-- (Brief `wave-reports/brief_follow8.md` §B-1 / §B-2. Lead-applied under the founder's mandate; his to confirm or reopen.)
-- Runner: db/scripts/migrate.js wraps this file in ONE transaction and records it in schema_migrations.
-- NEVER edit an applied migration — add a new numbered one. (0001–0265 are applied; nothing here edits them.)
--
-- WHAT WAS TRUE:
--   • FOLLOW-7 S-1: BroadcastScheduleCadenceJob runs on the ScheduledJobsRunner's kv_relay pool, and its state write SET columns
--     kv_relay is not granted, so it was refused 42501 on every tick: no scheduled broadcast was ever queued or failed. FOLLOW-8 B-1
--     narrows the job's write to 0179's kv_relay columns (BroadcastRepository.updateScheduleState) — in code, with no grant.
--   • Once the job works, every broadcast still `scheduled` in a database is a backlog, some of it long past its time. The lead's rule
--     (B-2): more than 1 hour past its scheduled time when the job first sees it, a broadcast is NEVER sent late; it moves
--     scheduled → failed (0179's guard and broadcast.state.ts both allow that move) with the reason "missed its scheduled time;
--     schedule it again". failure_reason is a CODE column (varchar(40), 0179's ck_tb_failure_reason: no_template, no_recipients,
--     role_retired, unrecorded); none of those four is true of a missed time, and the sentence itself is neither a code nor 40
--     characters. So the vocabulary gains `missed_schedule`; the words live in the web-tenant catalogues (bc.failure.missed_schedule).
--
-- WHAT IS TRUE AFTER THIS FILE
--   266.1  ck_tb_failure_reason allows failure_reason IS NULL or IN ('no_template', 'no_recipients', 'role_retired', 'unrecorded',
--          'missed_schedule'). Widening only: every row that satisfied the old CHECK satisfies this one (validated on ADD).
--   266.2  Self-check: the CHECK holds exactly those five codes; kv_relay's UPDATE on tenant_broadcasts is still exactly 0179's seven
--          columns (status, queued_at, fanned_out_at, failed_at, failure_reason, updated_at, updated_by) and no table-level UPDATE.
--
-- REVERSAL (hand-run; first move any `missed_schedule` row to 'unrecorded'):
--   UPDATE tenant_broadcasts SET failure_reason = 'unrecorded' WHERE failure_reason = 'missed_schedule';
--   ALTER TABLE tenant_broadcasts DROP CONSTRAINT ck_tb_failure_reason,
--     ADD CONSTRAINT ck_tb_failure_reason CHECK (failure_reason IS NULL OR failure_reason IN ('no_template', 'no_recipients', 'role_retired', 'unrecorded'));
-- ==================================================================================================================

-- ------------------------------------------------------------------------------------------------------------------
-- 266.1  THE VOCABULARY
-- ------------------------------------------------------------------------------------------------------------------
ALTER TABLE tenant_broadcasts DROP CONSTRAINT ck_tb_failure_reason,
  ADD CONSTRAINT ck_tb_failure_reason CHECK (
    failure_reason IS NULL OR failure_reason IN ('no_template', 'no_recipients', 'role_retired', 'unrecorded', 'missed_schedule'));
COMMENT ON CONSTRAINT ck_tb_failure_reason ON tenant_broadcasts IS
  'PC-56 TENANT-8e (0179), widened by FOLLOW-8 (0266): the failure codes. missed_schedule = the schedule job first saw the broadcast '
  'more than an hour past its scheduled time, and failed it rather than send it late (broadcast.state.ts BROADCAST_MISSED_AFTER_MS).';

-- ------------------------------------------------------------------------------------------------------------------
-- 266.2  SELF-CHECK
-- ------------------------------------------------------------------------------------------------------------------
DO $$
DECLARE def text; cols text;
BEGIN
  SELECT pg_get_constraintdef(c.oid) INTO def FROM pg_constraint c
   WHERE c.conrelid = 'tenant_broadcasts'::regclass AND c.conname = 'ck_tb_failure_reason' AND c.contype = 'c' AND c.convalidated;
  IF def IS NULL OR position('missed_schedule' IN def) = 0 OR position('no_template' IN def) = 0 OR position('no_recipients' IN def) = 0
     OR position('role_retired' IN def) = 0 OR position('unrecorded' IN def) = 0 THEN
    RAISE EXCEPTION '0266: ck_tb_failure_reason is not the five-code vocabulary (%)', def;
  END IF;
  IF has_table_privilege('kv_relay', 'tenant_broadcasts', 'UPDATE') THEN
    RAISE EXCEPTION '0266: kv_relay holds a table-level UPDATE on tenant_broadcasts — only 0179''s columns are granted';
  END IF;
  SELECT string_agg(a.attname, ',' ORDER BY a.attname) INTO cols FROM pg_attribute a
   WHERE a.attrelid = 'tenant_broadcasts'::regclass AND a.attnum > 0 AND NOT a.attisdropped
     AND has_column_privilege('kv_relay', 'tenant_broadcasts', a.attnum, 'UPDATE');
  IF cols IS DISTINCT FROM 'failed_at,failure_reason,fanned_out_at,queued_at,status,updated_at,updated_by' THEN
    RAISE EXCEPTION '0266: kv_relay''s UPDATE columns on tenant_broadcasts changed (%) — FOLLOW-8 grants nothing', cols;
  END IF;
END $$;
