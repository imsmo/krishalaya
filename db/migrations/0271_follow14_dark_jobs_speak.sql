-- ==================================================================================================================
-- MIGRATION 0271 — PC-56 FOLLOW-14 · THE DARK JOBS SPEAK CORRECTLY BEFORE THEY GO ON.
--   F13-3  `tenancy.plan_change_applied` reaches the tenant's owners: kv_relay may read two columns of `plans` (the plan names), and
--          the catalogue row `tenant.plan_change_applied` (copy in seed core/0007)
--   F13-5  expiry reminders are milestones, not a daily drip: `batch_expiry_reminders`, the durable (batch, milestone) record
-- (Brief `wave-reports/brief_follow14.md` §D. Lead-applied as product owner under the founder's 2026-12-06 mandate; his to confirm or reopen.)
-- F13-1 (the settlement day is the India calendar day) and F13-4 (a person is never notified of their own act) are code-only: the SQL
-- predicates live in the repositories, the actor exclusion in the notification map. Neither needs a schema change.
--
-- MONEY: none here. This file grants a READ of two non-price columns of `plans` and creates a table of reminder markers. It touches no
-- ledger, wallet, payout, invoice or price; no money moves. (F13-1, the settlement day, is money-adjacent — documents only — and is
-- recorded on the Law 9 list in build_follow14_notes.md; it has no SQL here.)
-- Every new path runs only behind a flag that stays OFF: `plan_downgrade_apply` (0267) and `batch_expiry_alerts` (0267). No flag is
-- added or switched by this file.
-- Runner: db/scripts/migrate.js wraps this file in ONE transaction and records it in schema_migrations.
-- NEVER edit an applied migration — add a new numbered one. (0001–0270 are applied; nothing here edits them.)
--
-- THE GRANT (271.1) — WHY IT IS UNAVOIDABLE, AND WHY IT IS THIS NARROW:
--   apps/worker/src/jobs/pending-plan-change.job.ts runs on the worker's ONE client, kv_relay — the worker holds no kv_app pool, so the
--   FOLLOW-13 T-3 route (read as kv_app under RLS) does not exist there. The copy must name the old and the new plan (brief F13-3), and
--   the names live only in `plans.default_name`, on which kv_relay held nothing. The owners need NO grant: kv_relay already reads
--   user_tenant_roles, roles and tenant_member_suspensions (0149).
--     GRANT SELECT (id, default_name) ON plans TO kv_relay   ← the job's `SELECT id::text AS id, default_name FROM plans WHERE id = ANY($1)`
--   Not a price column, not the table, not INSERT / UPDATE / DELETE. 271.4 asserts the exact set.
--
-- THE NOTICE (271.2) — tenant.plan_change_applied (important, push + in-app, opt-out allowed) → the tenant's active, unsuspended
--   tenant_admin holders (`recipientUserIds` in the payload). Variables: fromPlanName, toPlanName, effectiveOn (DD/MM/YYYY). No price.
--
-- THE REMINDER RECORD (271.3) — batch_expiry_reminders: one row per (tenant, batch, milestone) the batch_expiry_alerts clock has sent.
--   ProductBatchService.flagExpiring INSERTs it ON CONFLICT DO NOTHING as kv_app, inside the organisation's own transaction, together
--   with the outbox event: a conflict means "already sent", and nothing is written. The outbox event id changes on every write, so it
--   could never be the dedupe key; no existing dedupe in the outbox or the notification plane is keyed by a domain fact (the plane's
--   delivery id derives from the outbox event id, and notifications are subject to retention), so this is the minimal durable record.
--   House pattern (0253 / 0255): RLS ENABLE + FORCE, per-command policies on current_tenant_id(), REVOKE ALL then grant what is used.
--   kv_app: SELECT, INSERT. No UPDATE, no DELETE (a marker is never moved or withdrawn). Nothing for kv_relay, kv_readonly or kv_admin.
--
-- REVERSAL (hand-run):
--   REVOKE SELECT (id, default_name) ON plans FROM kv_relay;
--   DROP TABLE batch_expiry_reminders;   -- the clock would then remind on every milestone day it runs (no dedupe)
--   (the notification_events row may stay: an event nobody emits sends nothing)
-- ==================================================================================================================

-- ------------------------------------------------------------------------------------------------------------------
-- 271.1  kv_relay reads the plan NAMES (F13-3) — two columns, nothing else
-- ------------------------------------------------------------------------------------------------------------------
GRANT SELECT (id, default_name) ON plans TO kv_relay;

-- ------------------------------------------------------------------------------------------------------------------
-- 271.2  THE NOTICE (F13-3) — catalogue; copy in seed core/0007
-- ------------------------------------------------------------------------------------------------------------------
INSERT INTO notification_events (code, default_name, priority, default_channels, user_can_opt_out, batchable) VALUES
  ('tenant.plan_change_applied', 'The organisation plan has changed', 'important', '["push","inapp"]', true, false)
ON CONFLICT (code) DO NOTHING;

-- ------------------------------------------------------------------------------------------------------------------
-- 271.3  THE REMINDER RECORD (F13-5) — one row per (batch, milestone), ever
-- ------------------------------------------------------------------------------------------------------------------
CREATE TABLE batch_expiry_reminders (
  tenant_id    uuid        NOT NULL REFERENCES tenants(id),
  batch_id     uuid        NOT NULL REFERENCES product_batches(id),
  days_before  smallint    NOT NULL CHECK (days_before IN (7, 1, 0)),   -- the milestone: apps/api catalogue/domain/batch-expiry-milestones.ts
  expiry_date  date        NOT NULL,                                   -- the batch's expiry date when the reminder was sent (evidence)
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, batch_id, days_before)
);
COMMENT ON TABLE batch_expiry_reminders IS
  'PC-56 FOLLOW-14 F13-5 (0271): the batch_expiry_alerts clock''s durable dedupe — one row per (batch, milestone) whose catalogue.batch_expiring reminder was written to the outbox, in the same transaction. A conflict means already sent: nothing is written. Markers only: never updated or deleted.';
CREATE INDEX idx_batch_expiry_reminders_batch ON batch_expiry_reminders (batch_id);

ALTER TABLE batch_expiry_reminders ENABLE ROW LEVEL SECURITY;
ALTER TABLE batch_expiry_reminders FORCE ROW LEVEL SECURITY;
CREATE POLICY ber_read ON batch_expiry_reminders FOR SELECT USING (tenant_id = current_tenant_id());
CREATE POLICY ber_insert_own ON batch_expiry_reminders FOR INSERT WITH CHECK (tenant_id = current_tenant_id());

-- the default privileges of 0014 / 0018 would otherwise hand every role everything: start from nothing
REVOKE ALL ON batch_expiry_reminders FROM PUBLIC, kv_app, kv_relay, kv_readonly, kv_admin;
GRANT SELECT, INSERT ON batch_expiry_reminders TO kv_app;

-- ------------------------------------------------------------------------------------------------------------------
-- 271.4  SELF-CHECK
-- ------------------------------------------------------------------------------------------------------------------
DO $$
DECLARE
  got text[];
BEGIN
  -- kv_relay on plans: exactly SELECT (id), SELECT (default_name); no table-level privilege
  SELECT array_agg(x ORDER BY x) INTO got FROM (
    SELECT a.privilege_type || '(' || col.attname || ')' AS x
      FROM pg_attribute col CROSS JOIN LATERAL aclexplode(col.attacl) a
     WHERE col.attrelid = 'plans'::regclass AND col.attnum > 0 AND NOT col.attisdropped AND a.grantee = 'kv_relay'::regrole
    UNION ALL
    SELECT a.privilege_type || '(*)' FROM pg_class c CROSS JOIN LATERAL aclexplode(c.relacl) a
     WHERE c.oid = 'plans'::regclass AND a.grantee = 'kv_relay'::regrole) s;
  IF got IS DISTINCT FROM ARRAY['SELECT(default_name)', 'SELECT(id)'] THEN
    RAISE EXCEPTION '0271: kv_relay privileges on plans are % — expected exactly SELECT (id, default_name)', got;
  END IF;

  -- batch_expiry_reminders: kv_app SELECT + INSERT only; nobody else holds anything; RLS forced; the two policies live
  SELECT array_agg(x ORDER BY x) INTO got FROM (
    SELECT a.grantee::regrole::text || ':' || a.privilege_type AS x
      FROM pg_class c CROSS JOIN LATERAL aclexplode(c.relacl) a
     WHERE c.oid = 'batch_expiry_reminders'::regclass AND a.grantee <> c.relowner
    UNION ALL
    SELECT a.grantee::regrole::text || ':' || a.privilege_type || '(' || col.attname || ')'
      FROM pg_attribute col CROSS JOIN LATERAL aclexplode(col.attacl) a
     WHERE col.attrelid = 'batch_expiry_reminders'::regclass AND col.attnum > 0 AND NOT col.attisdropped) s;
  IF got IS DISTINCT FROM ARRAY['kv_app:INSERT', 'kv_app:SELECT'] THEN
    RAISE EXCEPTION '0271: privileges on batch_expiry_reminders are % — expected exactly kv_app SELECT and INSERT', got;
  END IF;
  IF NOT (SELECT relrowsecurity AND relforcerowsecurity FROM pg_class WHERE oid = 'batch_expiry_reminders'::regclass)
     OR (SELECT count(*) FROM pg_policies WHERE schemaname = 'public' AND tablename = 'batch_expiry_reminders') <> 2 THEN
    RAISE EXCEPTION '0271: batch_expiry_reminders must have RLS enabled AND forced, with its two policies';
  END IF;

  -- the notice is catalogued (this file switches no flag; the flags its paths sit behind are 0267's, seeded OFF)
  IF NOT EXISTS (SELECT 1 FROM notification_events WHERE code = 'tenant.plan_change_applied') THEN
    RAISE EXCEPTION '0271: tenant.plan_change_applied is not catalogued';
  END IF;
END $$;
