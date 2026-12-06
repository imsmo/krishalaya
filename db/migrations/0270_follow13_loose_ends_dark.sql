-- ==================================================================================================================
-- MIGRATION 0270 — PC-56 FOLLOW-13 · LOOSE ENDS TIED, DARK.
--   T-1  the nightly settlement statement job: honest (its audit actor) and dark, behind `settlement_statements_nightly` (NEW, OFF)
--   T-2  the writerless kv_admin powers on payout_batches (FOLLOW-12 F12-2): revoked, and 0268's two admin-only batch edges refused
--   T-3  the notification catalogue rows for the two dark FOLLOW-10b events (copy in seed core/0007)
-- (Brief `wave-reports/brief_follow13.md` §D. Lead-applied as product owner under the founder's 2026-12-06 mandate; his to confirm or reopen.)
--
-- **T-1 IS MONEY-ADJACENT (documents only) — LAW 9, FOUNDER REVIEW.** With `settlement_statements_nightly` ON, the nightly
-- `settlement-statements` clock (apps/api, kv_relay claim) ISSUES yesterday's settlement statements (settlement_statements rows,
-- settlement_lines.statement_id links, one audit row each with actor NULL / role `system`, a PDF if `document_pdfs` is ON). No ledger row,
-- wallet move or payout is created; payouts keep their own gate (0143 / 0260 / 0268). This file grants NOTHING; T-2 only REVOKES.
-- **T-2 IS REFUSING ONLY** (Law 9 by the lead): it narrows kv_admin on payout_batches and removes two edges from the batch trigger.
-- Runner: db/scripts/migrate.js wraps this file in ONE transaction and records it in schema_migrations.
-- NEVER edit an applied migration — add a new numbered one. (0001–0269 are applied; nothing here edits them. 270.3 RE-CREATES 0268's
-- assert_payout_batch_moves() after asserting the live body is still 0268's — the 0257 / 0260 / 0268 pattern.)
--
-- THE FLAG (feature_flags row, INSERT … ON CONFLICT (key) DO NOTHING, the 0243 / 0267 / 0269 precedent; seed core/0009 carries the same row):
--   settlement_statements_nightly  PLATFORM-WIDE (ON only at 100 % with no rules). apps/api SettlementStatementsCadenceJob (nightly). OFF ⇒
--                                  the clock reads the flag FIRST and opens no kv_relay connection: no query on settlement_lines, no
--                                  statement, no audit attempt ("skipped: settlement_statements_nightly OFF"). ON ⇒ yesterday's (UTC)
--                                  lines are statemented per seller — EXCEPT for a tenant whose `settlement_cycles` is ON (0144/0269):
--                                  per tenant the two are ALTERNATIVES, never both (FOLLOW-11's one-owner-per-line rule).
--   Until this wave the clock passed actor 'system-scheduled-job', which AuditWriter does not map to NULL, so every statement it tried
--   rolled back on audit_log.actor_user_id (uuid): it has NEVER issued one (FOLLOW-11 Finding 1). The code now passes 'system'. Seeding
--   the flag OFF keeps the fix from starting nightly statements in production on deploy.
--   PRE-CHECK before ON: `node db/scripts/report-settlement-statements-nightly.js [--as-of YYYY-MM-DD]` (read-only dry run).
--
-- THE REVOKE (270.2) — THE SURVEY (every kv_admin writer of payout_batches, grep of apps/admin-api/src at 47a33db6):
--   payout-ops.repository.ts recordPreflight  UPDATE payout_batches SET preflight, preflight_at, updated_at   ← KEPT (the preflight record)
--   approveBatch / returnBatch                 DELETED in FOLLOW-12 (their columns: status, approved_by_admin_id, approved_at,
--                                              returned_by_admin_id, returned_at, return_reason)                ← REVOKED here
--   No other admin-api file, script or package writes payout_batches as kv_admin. SELECT is unchanged (the console reads batches).
--
-- THE EDGES (270.3) — 0268's trg_payout_batch_moves admitted open → approved and open → returned for the admin realm. Their only writers
--   are gone (FOLLOW-12), so the trigger now refuses them for EVERY role (PAYOUT_BATCH_ILLEGAL_TRANSITION (0270)), and the admin-realm
--   evidence columns (approved_by_admin_id, approved_at, returned_by_admin_id, returned_at, return_reason) are frozen after INSERT
--   (PAYOUT_BATCH_FROZEN_FIELD (0270)). Every other rule of 0268's body is kept verbatim. 'returned' stays a legal STATUS (0114) for
--   historic rows, terminal as before. The machine is now exactly payout-batch.state.ts plus approved → executed (the close's one persist).
--
-- THE NOTICES (270.4) — catalogue rows for the two events the FOLLOW-10b clocks emit, so switching their flags ON sends real words:
--   catalogue.batch_expiring     (batch_expiry_alerts, OFF)        → the batch's store owner (product_batches.seller_user_id)
--   equipment.booking_cancelled  (equipment_booking_timeout, OFF)  → the renter and the machine's owner
--   push + in-app × en / hi / gu copy in seed core/0007 (above its version backfill), the 0269 precedent.
--
-- REVERSAL (hand-run):
--   GRANT UPDATE (status, approved_by_admin_id, approved_at, returned_by_admin_id, returned_at, return_reason) ON payout_batches TO kv_admin;
--   re-run 0268's 268.2 CREATE OR REPLACE FUNCTION assert_payout_batch_moves() block verbatim;
--   DELETE FROM feature_flags WHERE key = 'settlement_statements_nightly';   -- (and seed core/0009's row)
--   (the two notification_events rows may stay: an event nobody emits sends nothing)
-- ==================================================================================================================

-- ------------------------------------------------------------------------------------------------------------------
-- 270.1  THE FLAG — OFF (Law 10)
-- ------------------------------------------------------------------------------------------------------------------
INSERT INTO feature_flags (key, description, is_enabled, rollout_pct, rules) VALUES
  ('settlement_statements_nightly', 'PC-56 FOLLOW-13 T-1 (MONEY-ADJACENT, documents only; Law 9): the nightly settlement-statements clock issues yesterday''s (UTC) settlement statements per seller (audit actor NULL, role system). Platform-wide: ON only at 100 % with no targeting rules. A tenant whose settlement_cycles is ON is skipped - per tenant the two are alternatives. OFF = the clock reads this flag and runs no query. Pre-check: db/scripts/report-settlement-statements-nightly.js. Migration 0270 carries the same row.', false, 100, '{}')
ON CONFLICT (key) DO NOTHING;

-- ------------------------------------------------------------------------------------------------------------------
-- 270.2  kv_admin ON payout_batches — the writerless columns go (F12-2)
-- ------------------------------------------------------------------------------------------------------------------
REVOKE UPDATE (status, approved_by_admin_id, approved_at, returned_by_admin_id, returned_at, return_reason) ON payout_batches FROM kv_admin;

-- ------------------------------------------------------------------------------------------------------------------
-- 270.3  THE BATCH TRIGGER — 0268's two admin-only edges refused
-- ------------------------------------------------------------------------------------------------------------------
-- Body guard: the live body must still be 0268's. If a later file changed it, this one would silently undo that change.
DO $$
DECLARE body text := pg_get_functiondef('assert_payout_batch_moves()'::regprocedure);
BEGIN
  IF position('WHEN ''open''             THEN NEW.status IN (''executing'', ''failed'', ''approved'', ''returned'')' IN body) = 0
     OR position('PAYOUT_BATCH_INSERT_NOT_DRAFT (0268)' IN body) = 0
     OR position('PAYOUT_BATCH_TERMINAL (0268)' IN body) = 0
     OR position('PAYOUT_BATCH_EXECUTE_AT_EARLIER (0268)' IN body) = 0
     OR position('by the admin approval (open -> approved) — PAYOUT_BATCH_FROZEN_FIELD (0268)' IN body) = 0
     OR position('(0270)' IN body) > 0 THEN
    RAISE EXCEPTION '0270: assert_payout_batch_moves() is no longer 0268''s body — re-derive 270.3 by hand';
  END IF;
END $$;

CREATE OR REPLACE FUNCTION assert_payout_batch_moves() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE legal boolean;
BEGIN
  IF TG_OP = 'INSERT' THEN
    -- A batch is born a DRAFT: 'open' (a loan-disbursement or co-op run; the admin realm approves it) or 'pending_approval' (a tenant
    -- maker's batch, W146) — undecided, unexecuted, with nothing yet counted toward a signature.
    IF NEW.status NOT IN ('open', 'pending_approval')
       OR NEW.decided_by IS NOT NULL OR NEW.decided_at IS NOT NULL OR NEW.decision_note IS NOT NULL
       OR NEW.approved_by_admin_id IS NOT NULL OR NEW.approved_at IS NOT NULL
       OR NEW.returned_by_admin_id IS NOT NULL OR NEW.returned_at IS NOT NULL OR NEW.return_reason IS NOT NULL
       OR NEW.executed_at IS NOT NULL OR COALESCE(NEW.items_total_minor, 0) <> 0 THEN
      RAISE EXCEPTION 'payout batch %: a batch is born open or pending_approval, undecided, with items_total_minor 0 (got %) — PAYOUT_BATCH_INSERT_NOT_DRAFT (0268)',
        NEW.id, NEW.status
        USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;

  -- A terminal batch is history: nothing about it changes (the admin realm's refreshable preflight panel and updated_at aside).
  IF OLD.status IN ('rejected', 'expired', 'returned', 'executed', 'failed')
     AND (to_jsonb(NEW) - 'updated_at' - 'preflight' - 'preflight_at') IS DISTINCT FROM (to_jsonb(OLD) - 'updated_at' - 'preflight' - 'preflight_at') THEN
    RAISE EXCEPTION 'payout batch %: it is % (terminal); nothing about it changes — PAYOUT_BATCH_TERMINAL (0268)', OLD.id, OLD.status
      USING ERRCODE = 'check_violation';
  END IF;

  -- The state machine: apps/api/src/modules/payments/domain/payout-batch.state.ts, PAYOUT_BATCH_TRANSITIONS:
  --   open → executing | failed;  pending_approval → approved | rejected | expired;  approved → executing | failed;
  --   executing → executed | failed;  rejected, expired, executed, failed: terminal.
  -- PLUS the ONE edge real code writes that the file does not list (follow13-0270.spec.ts pins it):
  --   approved → executed  PayoutBatch.close() (payout-batch.entity.ts) moves approved → executing → executed in memory and the batch
  --                        close persists ONCE (PayoutBatchRepository.update, kv_relay).
  -- 0270 (FOLLOW-13 T-2) REFUSES 0268's two admin-realm edges, open → approved and open → returned: their only writers (admin-api
  -- payout-ops approveBatch / returnBatch) were deleted in FOLLOW-12, so nothing may take them. 'returned' stays a status (historic rows).
  -- approved → pending_approval is not a move: a signed batch can never be re-opened to add payouts.
  IF NEW.status IS DISTINCT FROM OLD.status THEN
    legal := CASE OLD.status
      WHEN 'open'             THEN NEW.status IN ('executing', 'failed')
      WHEN 'pending_approval' THEN NEW.status IN ('approved', 'rejected', 'expired')
      WHEN 'approved'         THEN NEW.status IN ('executing', 'failed', 'executed')
      WHEN 'executing'        THEN NEW.status IN ('executed', 'failed')
      ELSE false END;
    IF NOT legal THEN
      RAISE EXCEPTION 'payout batch %: % -> % is not a move of the batch state machine (payout-batch.state.ts; 0270 closed open -> approved | returned) — PAYOUT_BATCH_ILLEGAL_TRANSITION (0270)',
        OLD.id, OLD.status, NEW.status
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;

  -- execute_at never moves EARLIER (nor to NULL, which means "as soon as approved") — PAYOUT_BATCH_NOT_DUE would be stepped around.
  IF OLD.execute_at IS NOT NULL AND (NEW.execute_at IS NULL OR NEW.execute_at < OLD.execute_at) THEN
    RAISE EXCEPTION 'payout batch %: execute_at may never move earlier (% -> %) — PAYOUT_BATCH_EXECUTE_AT_EARLIER (0268)',
      OLD.id, OLD.execute_at, NEW.execute_at
      USING ERRCODE = 'check_violation';
  END IF;

  -- What the batch IS, frozen after INSERT (no code writes any of these after it: the survey). execute_at included: it never moves.
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id OR NEW.batch_type IS DISTINCT FROM OLD.batch_type
     OR NEW.prepared_by IS DISTINCT FROM OLD.prepared_by OR NEW.prepared_at IS DISTINCT FROM OLD.prepared_at
     OR NEW.cut_off_at IS DISTINCT FROM OLD.cut_off_at OR NEW.execute_at IS DISTINCT FROM OLD.execute_at
     OR NEW.checker_threshold_minor IS DISTINCT FROM OLD.checker_threshold_minor
     OR NEW.created_at IS DISTINCT FROM OLD.created_at OR NEW.created_by IS DISTINCT FROM OLD.created_by
     OR NEW.deleted_at IS DISTINCT FROM OLD.deleted_at OR NEW.opened_by_admin_id IS DISTINCT FROM OLD.opened_by_admin_id THEN
    RAISE EXCEPTION 'payout batch %: tenant_id, batch_type, prepared_by, prepared_at, cut_off_at, execute_at, checker_threshold_minor, created_at, created_by, deleted_at and opened_by_admin_id are frozen after INSERT — PAYOUT_BATCH_FROZEN_FIELD (0268)',
      OLD.id
      USING ERRCODE = 'check_violation';
  END IF;

  -- items_total_minor: written ONCE — prepare's setItemsTotal, from its birth 0, while the batch is pending_approval and undecided.
  IF NEW.items_total_minor IS DISTINCT FROM OLD.items_total_minor
     AND NOT (OLD.status = 'pending_approval' AND NEW.status = 'pending_approval' AND OLD.decided_by IS NULL
              AND COALESCE(OLD.items_total_minor, 0) = 0) THEN
    RAISE EXCEPTION 'payout batch %: items_total_minor is written once, at preparation (% -> %) — PAYOUT_BATCH_FROZEN_FIELD (0268)',
      OLD.id, OLD.items_total_minor, NEW.items_total_minor
      USING ERRCODE = 'check_violation';
  END IF;

  -- A decision's evidence is written once, by the decision itself, from NULL:
  --   decided_by / decided_at / decision_note — pending_approval → approved | rejected (the tenant plane, recordDecision).
  -- The admin realm's evidence has no decision left to write it (0270): approved_by_admin_id / approved_at and returned_by_admin_id /
  -- returned_at / return_reason never change after INSERT (they are born NULL; a historic row keeps what it has).
  IF (NEW.decided_by IS DISTINCT FROM OLD.decided_by OR NEW.decided_at IS DISTINCT FROM OLD.decided_at
      OR NEW.decision_note IS DISTINCT FROM OLD.decision_note)
     AND NOT (OLD.status = 'pending_approval' AND NEW.status IN ('approved', 'rejected')
              AND OLD.decided_by IS NULL AND OLD.decided_at IS NULL AND OLD.decision_note IS NULL) THEN
    RAISE EXCEPTION 'payout batch %: decided_by, decided_at and decision_note are written once, by the decision (pending_approval -> approved | rejected) — PAYOUT_BATCH_FROZEN_FIELD (0268)', OLD.id
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.approved_by_admin_id IS DISTINCT FROM OLD.approved_by_admin_id OR NEW.approved_at IS DISTINCT FROM OLD.approved_at
     OR NEW.returned_by_admin_id IS DISTINCT FROM OLD.returned_by_admin_id OR NEW.returned_at IS DISTINCT FROM OLD.returned_at
     OR NEW.return_reason IS DISTINCT FROM OLD.return_reason THEN
    RAISE EXCEPTION 'payout batch %: approved_by_admin_id, approved_at, returned_by_admin_id, returned_at and return_reason are never written after INSERT (no admin-realm decision exists since FOLLOW-12) — PAYOUT_BATCH_FROZEN_FIELD (0270)', OLD.id
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

-- (trg_payout_batch_moves — BEFORE INSERT OR UPDATE ON payout_batches, every column — is 0268's and keeps calling this function.)

-- ------------------------------------------------------------------------------------------------------------------
-- 270.4  THE NOTICES (T-3) — catalogue; copy in seed core/0007
-- ------------------------------------------------------------------------------------------------------------------
INSERT INTO notification_events (code, default_name, priority, default_channels, user_can_opt_out, batchable) VALUES
  ('catalogue.batch_expiring',    'A stock batch in your store is expiring', 'important', '["push","inapp"]', true, false),
  ('equipment.booking_cancelled', 'A machine booking was cancelled',          'important', '["push","inapp"]', true, false)
ON CONFLICT (code) DO NOTHING;

-- ------------------------------------------------------------------------------------------------------------------
-- 270.5  SELF-CHECK
-- ------------------------------------------------------------------------------------------------------------------
DO $$
DECLARE
  got text[];
  body text := pg_get_functiondef('assert_payout_batch_moves()'::regprocedure);
  flag text;
BEGIN
  -- kv_admin on payout_batches: exactly table SELECT + UPDATE on the preflight record's three columns; nothing else
  SELECT array_agg(x ORDER BY x) INTO got FROM (
    SELECT a.privilege_type || '(' || col.attname || ')' AS x
      FROM pg_attribute col CROSS JOIN LATERAL aclexplode(col.attacl) a
     WHERE col.attrelid = 'payout_batches'::regclass AND col.attnum > 0 AND NOT col.attisdropped AND a.grantee = 'kv_admin'::regrole
    UNION ALL
    SELECT a.privilege_type || '(*)' FROM pg_class c CROSS JOIN LATERAL aclexplode(c.relacl) a
     WHERE c.oid = 'payout_batches'::regclass AND a.grantee = 'kv_admin'::regrole) s;
  IF got IS DISTINCT FROM ARRAY['SELECT(*)', 'UPDATE(preflight)', 'UPDATE(preflight_at)', 'UPDATE(updated_at)'] THEN
    RAISE EXCEPTION '0270: kv_admin privileges on payout_batches are % — expected exactly SELECT and UPDATE (preflight, preflight_at, updated_at)', got;
  END IF;

  -- the trigger: the open arm is the domain's, the two admin edges are gone, the guard is live
  IF position('WHEN ''open''             THEN NEW.status IN (''executing'', ''failed'')' IN body) = 0
     OR position('''approved'', ''returned'')' IN body) > 0
     OR position('PAYOUT_BATCH_ILLEGAL_TRANSITION (0270)' IN body) = 0
     OR position('PAYOUT_BATCH_FROZEN_FIELD (0270)' IN body) = 0
     OR NOT EXISTS (SELECT 1 FROM pg_trigger t WHERE t.tgrelid = 'payout_batches'::regclass AND t.tgname = 'trg_payout_batch_moves'
                      AND t.tgfoid = 'assert_payout_batch_moves()'::regprocedure AND t.tgenabled = 'O')
     OR NOT EXISTS (SELECT 1 FROM pg_proc WHERE oid = 'assert_payout_batch_moves()'::regprocedure
                      AND proconfig @> ARRAY['search_path=public, pg_temp']) THEN
    RAISE EXCEPTION '0270: assert_payout_batch_moves() did not land as 0270''s body on an enabled trg_payout_batch_moves';
  END IF;

  -- the new flag exists, OFF, platform-shaped (Law 10)
  SELECT is_enabled::text || '/' || rollout_pct::text || '/' || rules::text INTO flag FROM feature_flags
   WHERE key = 'settlement_statements_nightly' AND deleted_at IS NULL;
  IF flag IS DISTINCT FROM 'false/100/{}' THEN
    RAISE EXCEPTION '0270: settlement_statements_nightly is % — expected present and OFF (false/100/{})', flag;
  END IF;

  -- the two catalogue rows exist
  IF (SELECT count(*) FROM notification_events WHERE code IN ('catalogue.batch_expiring', 'equipment.booking_cancelled')) <> 2 THEN
    RAISE EXCEPTION '0270: the two FOLLOW-10b notice codes are not both catalogued';
  END IF;
END $$;
