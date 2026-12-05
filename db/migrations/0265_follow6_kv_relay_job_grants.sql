-- ==================================================================================================================
-- MIGRATION 0265 — PC-56 FOLLOW-6 N-1 + N-2 · TWO kv_relay JOBS THAT WERE REFUSED CAN RUN — the moderation decision-notice executor
-- and the live-class reminder cadence get exactly the column privileges their own SQL uses, and nothing else. Grants only: no table,
-- no policy, no flag, no row written, no money. Nothing is granted to kv_app. Nothing is granted on subscription_plan_changes (M-1 is
-- STOPPED for the founder). The notifications retention DELETE (N-3) is a founder question and is NOT here.
-- (Brief `wave-reports/brief_follow6.md` §D N-1 / N-2; survey `wave-reports/survey_follow6.md` §1b, §1d, §3. Lead-applied under the
-- founder's mandate; his to confirm or reopen.)
-- Runner: db/scripts/migrate.js wraps this file in ONE transaction and records it in schema_migrations.
-- NEVER edit an applied migration — add a new numbered one. (0001–0264 are applied; nothing here edits them.)
--
-- WHAT WAS TRUE (survey ids):
--   • §1d / §1b — ModerationNoticeDeliveryCadenceJob (apps/api, ai-governance/jobs/moderation-notice-delivery.cadence-job.ts) runs on
--     the ScheduledJobsRunner's kv_relay pool every 60 s. 0112:213 `REVOKE ALL ON … moderation_action_notices FROM kv_app, kv_relay`
--     re-granted kv_app only, so its first statement (the queued scan, :66) raised 42501 on every tick: no moderation decision notice
--     has ever been delivered to a farmer or a reporter (REFUSED-READ), and its settle UPDATE (:166) would have been refused too.
--   • §1d — LiveReminderCadenceJob → LiveSessionService.remindTick (education) runs on the same kv_relay pool. 0079 Group 4 revoked ALL
--     on live_sessions from kv_relay and 0172 added the job without a re-grant, so `reminderCandidates` raised 42501 whenever the
--     `education` flag was on (REFUSED-READ); and 0172:168 granted live_class_reminders SELECT, INSERT only, so the recipients UPDATE
--     after the claim would have rolled the claim back for every class with members (SILENT-NOOP-WRITE).
--   • The tenant7c spec drove remindTick with the OWNER pool and pinned kv_relay's grant as SELECT, INSERT — which is why this never
--     went red. FOLLOW-6 re-points it at a kv_relay login, and the N-5 gate (apps/api/src/__tests__/follow6-kv-relay-grants.integration
--     .spec.ts) now EXPLAINs every statement each kv_relay job runs, as kv_relay, so a missing grant fails CI.
--
-- WHAT IS TRUE AFTER THIS FILE — every grant, with the statement that needs it:
--   265.1  moderation_action_notices → kv_relay
--          SELECT (id, tenant_id, order_id, report_id, recipient_kind, recipient_user_id, body, language_code, appeal_path,
--                  idempotency_key, attempts, status, deleted_at, queued_at, settled_at, notification_event_code)
--            — the scan (:66 reads id, status, deleted_at, attempts, queued_at); the FOR UPDATE claim (:81, the eleven columns it
--              returns + status, deleted_at); the four UPDATEs read id in WHERE and attempts / status / settled_at /
--              notification_event_code in their SET expressions (`attempts + 1`, `CASE … ELSE status`, `ELSE settled_at`,
--              `ELSE notification_event_code`).
--          UPDATE (attempts, status, detail, settled_at, notification_event_code, updated_at)
--            — the union of the SET lists of :92 (attempts, updated_at), :142 (attempts, status, settled_at, detail, updated_at) and
--              settle (status, detail, settled_at, notification_event_code, updated_at). It also satisfies FOR UPDATE's row lock.
--          No INSERT, no DELETE, no other column: admin-api writes the notice; the job only settles it. created_by / updated_by /
--          created_at / body / recipient … stay unwritable by kv_relay.
--   265.2  listing_moderation_orders → kv_relay   SELECT (id, listing_id, action, created_at)
--          appeals                    → kv_relay   SELECT (subject_ref, subject_action, status, decided_at, deleted_at)
--            — FOLLOW-6 N-1's backlog rule (lead): a notice whose decision was REVERSED before delivery is never delivered. The schema
--              records two reversals: a LATER moderation order on the same listing (a hold released, a release re-held, a hold
--              escalated to removal — the later order queues its own notice), and a removal OVERTURNED on appeal (appeals,
--              subject_ref 'listing:<id>', decided after the order). The claim reads exactly these columns to decide, and settles
--              such a notice `refused` with the reason. (Withdrawn = `deleted_at`, already filtered.) Found while narrowing: the
--              survey's grant list did not include these two reads, because the survey's job did not make them yet (E: recorded).
--   265.3  live_sessions → kv_relay   SELECT (id, tenant_id, title, scheduled_at, status, remind, deleted_at)
--            — live-session.repository.reminderCandidates reads exactly these seven columns (select list, join, WHERE). It already
--              reminds only for classes that have NOT started (`s.status = 'scheduled' AND s.scheduled_at > now`), and the domain's
--              remindersDue returns nothing once the start has passed — checked, not changed.
--          live_class_reminders → kv_relay   UPDATE (recipients)
--            — remindTick's `UPDATE live_class_reminders SET recipients=$2 WHERE id=$1` after the claim INSERT (0172 gave SELECT, INSERT).
--   Every other table those two jobs touch was checked on a fresh database: kv_relay already holds it (tenants, countries,
--   setting_definitions, tenant_settings, live_class_reminders SELECT/INSERT, live_session_registrations, outbox_events INSERT, and
--   the notification spine's tables the moderation job writes through on the same connection).
--   265.4  Self-check (DO block): kv_relay's final privileges on these four tables are EXACTLY the sets above — no table-level grant, no
--          other column, no other privilege — and kv_relay still holds nothing on subscription_plan_changes.
--
-- REVERSAL (hand-run; the two jobs go back to being refused):
--   REVOKE SELECT (id, tenant_id, order_id, report_id, recipient_kind, recipient_user_id, body, language_code, appeal_path,
--                  idempotency_key, attempts, status, deleted_at, queued_at, settled_at, notification_event_code),
--          UPDATE (attempts, status, detail, settled_at, notification_event_code, updated_at) ON moderation_action_notices FROM kv_relay;
--   REVOKE SELECT (id, listing_id, action, created_at) ON listing_moderation_orders FROM kv_relay;
--   REVOKE SELECT (subject_ref, subject_action, status, decided_at, deleted_at) ON appeals FROM kv_relay;
--   REVOKE SELECT (id, tenant_id, title, scheduled_at, status, remind, deleted_at) ON live_sessions FROM kv_relay;
--   REVOKE UPDATE (recipients) ON live_class_reminders FROM kv_relay;
-- ==================================================================================================================

-- ------------------------------------------------------------------------------------------------------------------
-- 265.1  THE MODERATION DECISION-NOTICE EXECUTOR (N-1)
-- ------------------------------------------------------------------------------------------------------------------
GRANT SELECT (id, tenant_id, order_id, report_id, recipient_kind, recipient_user_id, body, language_code, appeal_path,
              idempotency_key, attempts, status, deleted_at, queued_at, settled_at, notification_event_code)
  ON moderation_action_notices TO kv_relay;
GRANT UPDATE (attempts, status, detail, settled_at, notification_event_code, updated_at)
  ON moderation_action_notices TO kv_relay;

-- ------------------------------------------------------------------------------------------------------------------
-- 265.2  ITS BACKLOG RULE: WAS THE DECISION REVERSED BEFORE DELIVERY? (N-1, lead)
-- ------------------------------------------------------------------------------------------------------------------
GRANT SELECT (id, listing_id, action, created_at) ON listing_moderation_orders TO kv_relay;
GRANT SELECT (subject_ref, subject_action, status, decided_at, deleted_at) ON appeals TO kv_relay;

-- ------------------------------------------------------------------------------------------------------------------
-- 265.3  THE LIVE-CLASS REMINDER CADENCE (N-2)
-- ------------------------------------------------------------------------------------------------------------------
GRANT SELECT (id, tenant_id, title, scheduled_at, status, remind, deleted_at) ON live_sessions TO kv_relay;
GRANT UPDATE (recipients) ON live_class_reminders TO kv_relay;

-- ------------------------------------------------------------------------------------------------------------------
-- 265.4  SELF-CHECK — kv_relay's final privileges on the four tables, exactly
-- ------------------------------------------------------------------------------------------------------------------
DO $$
DECLARE
  want text[] := ARRAY[
    -- table.privilege(column), sorted; a table-level grant would show as table.privilege(*)
    'appeals.SELECT(decided_at)', 'appeals.SELECT(deleted_at)', 'appeals.SELECT(status)', 'appeals.SELECT(subject_action)',
    'appeals.SELECT(subject_ref)',
    'listing_moderation_orders.SELECT(action)', 'listing_moderation_orders.SELECT(created_at)', 'listing_moderation_orders.SELECT(id)',
    'listing_moderation_orders.SELECT(listing_id)',
    'live_sessions.SELECT(deleted_at)', 'live_sessions.SELECT(id)', 'live_sessions.SELECT(remind)', 'live_sessions.SELECT(scheduled_at)',
    'live_sessions.SELECT(status)', 'live_sessions.SELECT(tenant_id)', 'live_sessions.SELECT(title)',
    'moderation_action_notices.SELECT(appeal_path)', 'moderation_action_notices.SELECT(attempts)', 'moderation_action_notices.SELECT(body)',
    'moderation_action_notices.SELECT(deleted_at)', 'moderation_action_notices.SELECT(id)', 'moderation_action_notices.SELECT(idempotency_key)',
    'moderation_action_notices.SELECT(language_code)', 'moderation_action_notices.SELECT(notification_event_code)',
    'moderation_action_notices.SELECT(order_id)', 'moderation_action_notices.SELECT(queued_at)', 'moderation_action_notices.SELECT(recipient_kind)',
    'moderation_action_notices.SELECT(recipient_user_id)', 'moderation_action_notices.SELECT(report_id)', 'moderation_action_notices.SELECT(settled_at)',
    'moderation_action_notices.SELECT(status)', 'moderation_action_notices.SELECT(tenant_id)',
    'moderation_action_notices.UPDATE(attempts)', 'moderation_action_notices.UPDATE(detail)', 'moderation_action_notices.UPDATE(notification_event_code)',
    'moderation_action_notices.UPDATE(settled_at)', 'moderation_action_notices.UPDATE(status)', 'moderation_action_notices.UPDATE(updated_at)'];
  got text[];
  lcr text[];
BEGIN
  -- column grants (pg_attribute.attacl) and table grants (pg_class.relacl) held DIRECTLY by kv_relay on the four tables
  SELECT array_agg(x ORDER BY x) INTO got FROM (
    SELECT c.relname || '.' || a.privilege_type || '(' || col.attname || ')' AS x
      FROM pg_class c JOIN pg_attribute col ON col.attrelid = c.oid AND col.attnum > 0 AND NOT col.attisdropped
      CROSS JOIN LATERAL aclexplode(col.attacl) a
     WHERE c.relname IN ('moderation_action_notices', 'listing_moderation_orders', 'appeals', 'live_sessions')
       AND c.relnamespace = 'public'::regnamespace AND a.grantee = 'kv_relay'::regrole
    UNION ALL
    SELECT c.relname || '.' || a.privilege_type || '(*)'
      FROM pg_class c CROSS JOIN LATERAL aclexplode(c.relacl) a
     WHERE c.relname IN ('moderation_action_notices', 'listing_moderation_orders', 'appeals', 'live_sessions')
       AND c.relnamespace = 'public'::regnamespace AND a.grantee = 'kv_relay'::regrole) s;
  IF got IS DISTINCT FROM want THEN
    RAISE EXCEPTION '0265: kv_relay privileges on the N-1/N-2 tables are % — expected exactly %', got, want;
  END IF;

  -- live_class_reminders: 0172's table-level SELECT, INSERT, plus exactly UPDATE (recipients)
  SELECT array_agg(x ORDER BY x) INTO lcr FROM (
    SELECT a.privilege_type || '(' || col.attname || ')' AS x
      FROM pg_attribute col CROSS JOIN LATERAL aclexplode(col.attacl) a
     WHERE col.attrelid = 'live_class_reminders'::regclass AND col.attnum > 0 AND a.grantee = 'kv_relay'::regrole
    UNION ALL
    SELECT a.privilege_type || '(*)' FROM pg_class c CROSS JOIN LATERAL aclexplode(c.relacl) a
     WHERE c.oid = 'live_class_reminders'::regclass AND a.grantee = 'kv_relay'::regrole) s;
  IF lcr IS DISTINCT FROM ARRAY['INSERT(*)', 'SELECT(*)', 'UPDATE(recipients)'] THEN
    RAISE EXCEPTION '0265: kv_relay privileges on live_class_reminders are % — expected INSERT(*), SELECT(*), UPDATE(recipients)', lcr;
  END IF;

  -- M-1 is STOPPED for the founder: kv_relay holds nothing on subscription_plan_changes, at table or column level
  IF has_any_column_privilege('kv_relay', 'subscription_plan_changes', 'SELECT')
     OR has_any_column_privilege('kv_relay', 'subscription_plan_changes', 'UPDATE')
     OR has_any_column_privilege('kv_relay', 'subscription_plan_changes', 'INSERT')
     OR has_table_privilege('kv_relay', 'subscription_plan_changes', 'DELETE') THEN
    RAISE EXCEPTION '0265: kv_relay holds a privilege on subscription_plan_changes — M-1 is STOPPED for the founder (FOLLOW-6)';
  END IF;

END $$;
