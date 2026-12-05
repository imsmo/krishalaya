-- ==================================================================================================================
-- MIGRATION 0259 — PC-56 FOLLOW-1d · A DISPUTE THAT CANNOT PAUSE ITS ORDER IS NEVER DROPPED SILENTLY (one new platform notice kind).
-- Runner: db/scripts/migrate.js wraps this file in ONE transaction and records it in schema_migrations.
-- NEVER edit an applied migration — add a new numbered one. (0001–0258 are applied; nothing here edits them.)
-- Touches NO wallet / ledger table, moves NO money, switches NO flag, rewrites NO row. It only WIDENS what kv_app may insert into the
-- admin realm's in-app queue by ONE platform kind and four PII-free summary keys.
-- ==================================================================================================================
--
-- WHY A MIGRATION (the brief expected none; this is the one thing that needed it):
--   FOLLOW-1d D-4 (lead-applied): "When a dispute opens on an order that can no longer transition, increment a metric and write an ops
--   notice (existing pattern). Never drop it silently." The existing pattern is `core/notify/ops-notice.ts` → `platform_ops_notices`,
--   and 0252 pins that table's kinds by CHECK (`platform_ops_notices_kind_check`, `ck_pon_platform_kinds`), by kv_app's INSERT policy
--   (`platform_ops_notices_insert_platform`) and its summary keys (`ck_pon_summary`). A new kind cannot be written without widening
--   all four, so the notice the decision asks for is unrepresentable without this file.
--
-- WHAT WAS TRUE (survey_follow1.md §1-4 / F-11; verified by the builder):
--   • apps/api … orders/events/handlers/dispute-opened.handler.ts returned silently when the order could not move to `disputed`
--     (`created`, `payment_pending`, `refunded`, `partially_refunded`, `cancelled`). A dispute was then open on an order nobody paused,
--     and nothing anywhere said so.
--
-- WHAT IS TRUE AFTER THIS FILE:
--   259.1  `order_dispute_unpausable` is a PLATFORM notice kind (tenant_id NULL, like 0252's three), insertable by kv_app (INSERT only,
--          platform kinds only — the same policy re-created with one more kind; the policy COUNT does not move).
--   259.2  the summary may also carry `tenantId`, `orderId`, `disputeId`, `orderStatus` — ids and a status code, never a person.
--          (`eventCode` is 0252's.) Idempotent on (kind, ref_id) as before: ref_id is derived from the dispute id, so a redelivered
--          event is one row.
--   Kept exactly: every other kind, every other key, the tenant/platform split, "summary is an object", RLS on the table.
-- ==================================================================================================================

-- ------------------------------------------------------------------------------------------------------------------
-- 259.1  THE KIND
-- ------------------------------------------------------------------------------------------------------------------
ALTER TABLE platform_ops_notices DROP CONSTRAINT IF EXISTS platform_ops_notices_kind_check;
ALTER TABLE platform_ops_notices ADD CONSTRAINT platform_ops_notices_kind_check
  CHECK (kind IN ('setup_call_requested', 'sms_budget_80', 'sms_budget_100', 'notification_failed_final', 'order_dispute_unpausable'));
ALTER TABLE platform_ops_notices DROP CONSTRAINT IF EXISTS ck_pon_platform_kinds;
ALTER TABLE platform_ops_notices ADD CONSTRAINT ck_pon_platform_kinds
  CHECK (tenant_id IS NOT NULL OR kind IN ('sms_budget_80', 'sms_budget_100', 'notification_failed_final', 'order_dispute_unpausable'));

DROP POLICY IF EXISTS platform_ops_notices_insert_platform ON platform_ops_notices;
CREATE POLICY platform_ops_notices_insert_platform ON platform_ops_notices FOR INSERT TO kv_app
  WITH CHECK (tenant_id IS NULL AND kind IN ('sms_budget_80', 'sms_budget_100', 'notification_failed_final', 'order_dispute_unpausable'));

-- ------------------------------------------------------------------------------------------------------------------
-- 259.2  THE SUMMARY KEYS (still no PII)
-- ------------------------------------------------------------------------------------------------------------------
ALTER TABLE platform_ops_notices DROP CONSTRAINT IF EXISTS ck_pon_summary;
ALTER TABLE platform_ops_notices ADD CONSTRAINT ck_pon_summary CHECK (
  jsonb_typeof(summary) = 'object'
  AND (summary - ARRAY['slotStart', 'slotEnd', 'language', 'phoneMasked',
                       'day', 'spentPaise', 'capPaise', 'thresholdPct',
                       'eventCode', 'channel', 'attempts', 'reason',
                       'tenantId', 'orderId', 'disputeId', 'orderStatus']) = '{}'::jsonb);

COMMENT ON TABLE platform_ops_notices IS
  'PC-56 TENANT-SW-d + NOTIFY-1b + FOLLOW-1d: the ADMIN REALM''s in-app queue (the platform has no other alert channel to the ops team). Tenant notices (setup_call_requested) carry their tenant; PLATFORM notices (sms_budget_80 / sms_budget_100 once per budget day, notification_failed_final once per notification, order_dispute_unpausable once per dispute opened on an order that could not be paused — 0259) carry NULL. Idempotent on (kind, ref_id); summary PII-free by CHECK; read and acknowledged by apps/admin-api (kv_admin).';

-- ------------------------------------------------------------------------------------------------------------------
-- 259.3  ASSERTIONS — the file did what it says, or the transaction aborts
-- ------------------------------------------------------------------------------------------------------------------
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'platform_ops_notices'
                  AND policyname = 'platform_ops_notices_insert_platform' AND cmd = 'INSERT'
                  AND with_check LIKE '%order_dispute_unpausable%' AND with_check LIKE '%notification_failed_final%') THEN
    RAISE EXCEPTION '0259: platform_ops_notices_insert_platform does not admit order_dispute_unpausable alongside the 0252 kinds';
  END IF;
  IF (SELECT count(*) FROM pg_constraint WHERE conrelid = 'platform_ops_notices'::regclass
        AND conname IN ('platform_ops_notices_kind_check', 'ck_pon_platform_kinds', 'ck_pon_summary')) <> 3 THEN
    RAISE EXCEPTION '0259: a platform_ops_notices constraint is missing';
  END IF;
END $$;
