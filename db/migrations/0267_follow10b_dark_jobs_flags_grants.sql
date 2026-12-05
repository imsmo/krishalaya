-- ==================================================================================================================
-- MIGRATION 0267 — PC-56 FOLLOW-10b · THREE IDLE kv_relay JOBS ARE BUILT, DARK: plan downgrades (FOLLOW-6 M-1), batch-expiry reminders
-- (FOLLOW-7 S-2) and the equipment confirm-timeout (FOLLOW-7 S-3, OPS4-B15). Each gets a NEW platform flag, seeded OFF, and kv_relay gets
-- exactly the column privileges the job's own SQL needs, so the path can work the day the founder switches the flag ON. Nothing a user
-- sees changes while the flags are OFF: each job reads its flag FIRST and, while OFF, runs no other statement.
--
-- **MONEY-ADJACENT — LAW 9, FOUNDER REVIEW.** 267.1 lets the worker apply a scheduled plan DOWNGRADE (it lowers `subscriptions.price_minor`,
-- which every later SaaS invoice is raised at). It moves no money, issues no credit and changes no invoice; it is on the founder's Law 9
-- list because a downgrade changes what a tenant is billed. 267.2 and 267.3 are not money (re-checked: no escrow is held before a hire is
-- confirmed, and the timeout acts only on `requested` | `quoted`).
-- (Brief `wave-reports/brief_follow10b.md` §D P-1..P-3. Lead-applied under the founder's mandate; his to confirm or reopen.)
-- Runner: db/scripts/migrate.js wraps this file in ONE transaction and records it in schema_migrations.
-- NEVER edit an applied migration — add a new numbered one. (0001–0266 are applied; nothing here edits them.)
--
-- THE THREE FLAGS (feature_flags rows, INSERT … ON CONFLICT (key) DO NOTHING, the 0243 / 0256 precedent; seed core/0009 carries the same
-- three rows, OFF). Each is PLATFORM-WIDE: no tenant to target, so a partial rollout or tenant rule reads as OFF.
--   plan_downgrade_apply        apps/worker pending-plan-change (hourly). OFF ⇒ the job reads the flag and stops: no query on
--                               subscriptions or subscription_plan_changes, no error (before this file it raised a swallowed 42501 every
--                               hour). Pre-check before ON: `node db/scripts/report-pending-plan-changes.js` (read-only) — review the
--                               backlog it lists; credits for past over-charges are a separate founder decision.
--   batch_expiry_alerts         apps/api BatchExpiryAlertsClock (daily). OFF ⇒ no query on product_batches.
--   equipment_booking_timeout   apps/api BookingConfirmTimeoutClock (every 15 min). OFF ⇒ no query on equipment_bookings.
--
-- THE GRANTS — to kv_relay only (kv_app gets nothing new), each with the statement that needs it:
--   267.1  subscription_plan_changes → kv_relay
--          SELECT (tenant_id, subscription_id, applied_at, direction)
--            — pending-plan-change.job.ts `UPDATE subscription_plan_changes SET applied_at = now() WHERE tenant_id = $1 AND
--              subscription_id = $2 AND applied_at IS NULL AND direction = 'downgrade'`: an UPDATE's WHERE reads these four columns.
--          UPDATE (applied_at)
--            — the same statement's SET list. (updated_at is stamped by the table's own BEFORE trigger, which needs no privilege.)
--          Nothing else: no INSERT, no DELETE, no other column; the arithmetic and the invoice link stay unwritable by kv_relay. Every other
--          table the job touches (subscriptions SELECT/UPDATE, audit_log INSERT, outbox_events INSERT, feature_flags SELECT) kv_relay already
--          holds — checked on a fresh database; the N-5 gate EXPLAINs every statement as kv_relay.
--   267.2  product_batches → kv_relay   SELECT (id, tenant_id, product_id, expiry_date, deleted_at, is_recalled, qty_remaining)
--            — ProductBatchRepository.findExpiringSoon's select list and WHERE, exactly. No UPDATE: the job changes no batch. Its claim no
--              longer takes FOR UPDATE SKIP LOCKED (the lock was released at the claim's COMMIT, before any alert, so it guarded nothing).
--              Each reminder is written by ProductBatchService.flagExpiring as kv_app, in the organisation's own transaction.
--   267.3  equipment_bookings → kv_relay   SELECT (id, tenant_id, status, scheduled_at, deleted_at)
--            — EquipmentBookingRepository.findDueToTimeout's select list and WHERE, exactly (FOR UPDATE dropped for the same reason).
--              The cancel is EquipmentBookingService.timeout, as kv_app, through equipment-booking.state.ts (Law 5).
--   267.4  Self-check (DO block): kv_relay's privileges on the three tables are EXACTLY the sets above (no table-level grant, no other
--          column), kv_app's on subscription_plan_changes are still 0126's table-level SELECT, INSERT, UPDATE, and the three flags exist OFF.
--
-- REVERSAL (hand-run; the three jobs go back to being refused — harmless while their flags are OFF, because OFF runs no statement):
--   REVOKE SELECT (tenant_id, subscription_id, applied_at, direction), UPDATE (applied_at) ON subscription_plan_changes FROM kv_relay;
--   REVOKE SELECT (id, tenant_id, product_id, expiry_date, deleted_at, is_recalled, qty_remaining) ON product_batches FROM kv_relay;
--   REVOKE SELECT (id, tenant_id, status, scheduled_at, deleted_at) ON equipment_bookings FROM kv_relay;
--   DELETE FROM feature_flags WHERE key IN ('plan_downgrade_apply', 'batch_expiry_alerts', 'equipment_booking_timeout');
--   -- (and seed core/0009's three rows)
-- ==================================================================================================================

-- ------------------------------------------------------------------------------------------------------------------
-- THE FLAGS — OFF (Law 10)
-- ------------------------------------------------------------------------------------------------------------------
INSERT INTO feature_flags (key, description, is_enabled, rollout_pct, rules) VALUES
  ('plan_downgrade_apply', 'PC-56 FOLLOW-10b P-1 (FOLLOW-6 M-1, Law 10; MONEY-ADJACENT, Law 9): the worker job `pending-plan-change` APPLIES a scheduled plan downgrade on its effective date (moves the plan and price, stamps the plan-change row applied, audit row + tenant notice). Platform-wide: ON only at 100 % with no targeting rules. OFF = the job reads this flag and stops (no query, no error). Before ON: run db/scripts/report-pending-plan-changes.js and review the backlog; credits for past over-charges are a separate founder decision. Migration 0267 carries the same row.', false, 100, '{}'),
  ('batch_expiry_alerts', 'PC-56 FOLLOW-10b P-2 (FOLLOW-7 S-2, Law 10): the daily batch-expiry clock writes one catalogue.batch_expiring reminder per in-stock store batch expiring within 30 days (or expired), through the outbox. Platform-wide. OFF = no query on product_batches. Not money. Migration 0267 carries the same row.', false, 100, '{}'),
  ('equipment_booking_timeout', 'PC-56 FOLLOW-10b P-3 (FOLLOW-7 S-3 / OPS4-B15, Law 10): the 15-minute clock cancels a hire still requested or quoted past its scheduled time (confirm_timeout). Platform-wide. OFF = no query on equipment_bookings. Not money: no escrow is held before confirmation. Migration 0267 carries the same row.', false, 100, '{}')
ON CONFLICT (key) DO NOTHING;

-- ------------------------------------------------------------------------------------------------------------------
-- 267.1  PLAN DOWNGRADES (P-1) — money-adjacent, Law 9
-- ------------------------------------------------------------------------------------------------------------------
GRANT SELECT (tenant_id, subscription_id, applied_at, direction) ON subscription_plan_changes TO kv_relay;
GRANT UPDATE (applied_at) ON subscription_plan_changes TO kv_relay;

-- ------------------------------------------------------------------------------------------------------------------
-- 267.2  BATCH-EXPIRY REMINDERS (P-2)
-- ------------------------------------------------------------------------------------------------------------------
GRANT SELECT (id, tenant_id, product_id, expiry_date, deleted_at, is_recalled, qty_remaining) ON product_batches TO kv_relay;

-- ------------------------------------------------------------------------------------------------------------------
-- 267.3  EQUIPMENT CONFIRM-TIMEOUT (P-3)
-- ------------------------------------------------------------------------------------------------------------------
GRANT SELECT (id, tenant_id, status, scheduled_at, deleted_at) ON equipment_bookings TO kv_relay;

-- ------------------------------------------------------------------------------------------------------------------
-- 267.4  SELF-CHECK
-- ------------------------------------------------------------------------------------------------------------------
DO $$
DECLARE
  want text[] := ARRAY[
    -- table.privilege(column), sorted; a table-level grant would show as table.privilege(*)
    'equipment_bookings.SELECT(deleted_at)', 'equipment_bookings.SELECT(id)', 'equipment_bookings.SELECT(scheduled_at)',
    'equipment_bookings.SELECT(status)', 'equipment_bookings.SELECT(tenant_id)',
    'product_batches.SELECT(deleted_at)', 'product_batches.SELECT(expiry_date)', 'product_batches.SELECT(id)',
    'product_batches.SELECT(is_recalled)', 'product_batches.SELECT(product_id)', 'product_batches.SELECT(qty_remaining)',
    'product_batches.SELECT(tenant_id)',
    'subscription_plan_changes.SELECT(applied_at)', 'subscription_plan_changes.SELECT(direction)',
    'subscription_plan_changes.SELECT(subscription_id)', 'subscription_plan_changes.SELECT(tenant_id)',
    'subscription_plan_changes.UPDATE(applied_at)'];
  got text[];
  app text[];
  flags text[];
BEGIN
  SELECT array_agg(x ORDER BY x) INTO got FROM (
    SELECT c.relname || '.' || a.privilege_type || '(' || col.attname || ')' AS x
      FROM pg_class c JOIN pg_attribute col ON col.attrelid = c.oid AND col.attnum > 0 AND NOT col.attisdropped
      CROSS JOIN LATERAL aclexplode(col.attacl) a
     WHERE c.relname IN ('subscription_plan_changes', 'product_batches', 'equipment_bookings')
       AND c.relnamespace = 'public'::regnamespace AND a.grantee = 'kv_relay'::regrole
    UNION ALL
    SELECT c.relname || '.' || a.privilege_type || '(*)'
      FROM pg_class c CROSS JOIN LATERAL aclexplode(c.relacl) a
     WHERE c.relname IN ('subscription_plan_changes', 'product_batches', 'equipment_bookings')
       AND c.relnamespace = 'public'::regnamespace AND a.grantee = 'kv_relay'::regrole) s;
  IF got IS DISTINCT FROM want THEN
    RAISE EXCEPTION '0267: kv_relay privileges on the FOLLOW-10b tables are % — expected exactly %', got, want;
  END IF;

  -- kv_app gets nothing new: on subscription_plan_changes it still holds exactly 0126's table-level SELECT, INSERT, UPDATE, and no column grant
  SELECT array_agg(x ORDER BY x) INTO app FROM (
    SELECT a.privilege_type || '(' || col.attname || ')' AS x
      FROM pg_attribute col CROSS JOIN LATERAL aclexplode(col.attacl) a
     WHERE col.attrelid = 'subscription_plan_changes'::regclass AND col.attnum > 0 AND a.grantee = 'kv_app'::regrole
    UNION ALL
    SELECT a.privilege_type || '(*)' FROM pg_class c CROSS JOIN LATERAL aclexplode(c.relacl) a
     WHERE c.oid = 'subscription_plan_changes'::regclass AND a.grantee = 'kv_app'::regrole) s;
  IF app IS DISTINCT FROM ARRAY['INSERT(*)', 'SELECT(*)', 'UPDATE(*)'] THEN
    RAISE EXCEPTION '0267: kv_app privileges on subscription_plan_changes are % — expected 0126''s INSERT(*), SELECT(*), UPDATE(*)', app;
  END IF;

  -- the three flags exist, OFF (Law 10)
  SELECT array_agg(key || '=' || is_enabled::text ORDER BY key) INTO flags FROM feature_flags
   WHERE key IN ('plan_downgrade_apply', 'batch_expiry_alerts', 'equipment_booking_timeout') AND deleted_at IS NULL;
  IF flags IS DISTINCT FROM ARRAY['batch_expiry_alerts=false', 'equipment_booking_timeout=false', 'plan_downgrade_apply=false'] THEN
    RAISE EXCEPTION '0267: the FOLLOW-10b flags are % — expected all three present and OFF', flags;
  END IF;
END $$;
