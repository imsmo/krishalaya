-- ==================================================================================================================
-- MIGRATION 0272 — PC-56 FOLLOW-15 · THE MONEY'S OWNER SIGNS; THE PLATFORM ONLY COUNTS.
--   R-1  a run batch (loan disbursement, co-op) is submitted by a member of the tenant that owns its money — open → pending_approval with
--        prepared_by named — and decided by a DIFFERENT member through the existing checker path. Behind `run_batch_approval` (NEW, OFF).
--   R-2  the platform console sees AGGREGATES of payout batches only: platform_payout_batch_summary(), a pinned SECURITY DEFINER that
--        kv_admin alone may execute. No RLS policy and no table grant for kv_admin is added.
--   R-3  is code only (db/scripts/backfill-settlement-statements.js, owner-run): no SQL here.
-- (Brief `wave-reports/brief_follow15.md` §D; the lead's decisions under the founder's delegation of 2026-12-06, recorded in
-- KRISHALAYA_MASTER_CONTEXT.md "FOUNDER DELEGATION 2026-12-06". His to confirm or reopen.)
--
-- **MONEY-ADJACENT — LAW 9, ON THE FOUNDER'S LIST (the lead signs).** This file moves no money, writes no ledger row, calls no wallet and
-- changes nothing about how an APPROVED batch executes. What it changes on a money table:
--   • kv_app may UPDATE payout_batches.prepared_by and prepared_at (272.2) — the maker's name and time, nothing else;
--   • the batch trigger admits ONE more move, open → pending_approval, and ONLY in the submit shape (272.3): a loan_disbursement or
--     coop_* batch of a tenant, prepared_by a live, unsuspended member of THAT tenant and prepared_at now(), both written once from NULL.
--     A bare status move, a stranger to the tenant, a second naming or any other batch type is refused by name
--     (PAYOUT_BATCH_ILLEGAL_TRANSITION (0272)); prepared_by / prepared_at stay frozen for every other UPDATE (PAYOUT_BATCH_FROZEN_FIELD).
-- NOT CHANGED (the HARDEN-2 / 0268 / 0270 gate is the net): no CHECK is touched; open → approved and open → returned stay refused for every
-- role; ck_payout_batch_plane still demands a maker on pending_approval; ck_payout_batch_maker_ne_checker still refuses the maker as
-- checker; uq_payout_batch_pending still allows ONE pending/approved batch per (tenant, batch_type); the platform signs nothing.
-- Runner: db/scripts/migrate.js wraps this file in ONE transaction and records it in schema_migrations.
-- NEVER edit an applied migration — add a new numbered one. (0001–0271 are applied; nothing here edits them. 272.3 RE-CREATES 0270's
-- assert_payout_batch_moves() after asserting the live body is still 0270's — the 0257 / 0260 / 0268 / 0270 pattern. Every line of 0270's
-- body is kept, its messages and their (0268) / (0270) tags included; the four 0272 additions — the submit flag, the submit edge, the frozen-field exception and the checker-membership rule — are marked in place.)
--
-- WHO OWNS A RUN BATCH'S MONEY (the brief's survey; build_follow15_notes.md §1):
--   loan_disbursement  LoanDisbursementService.run (apps/api fintech, kv_app, `loan.manage`, maker ≠ confirmer of the RUN) inserts the batch
--                      `open` with tenant_id = the FPO. The FPO is the lender of record (0225 header: "a partner session can never disburse
--                      … the FPO is the lender of record"; 0231: "no wallet_accounts row can belong to a financial_partner"), and the payouts
--                      carry the tenant's id and leave from the tenant's money (org-wallet.ts: fintech.loan_disbursal writes `main`). The
--                      lender organisation (loan_products.partner_id) owns the PRODUCT, not the money, and has no tenant membership. So
--                      the owner is the TENANT for both types, and "members of the owner" = members of the batch's tenant.
--   coop_<purpose>     CoopPayoutService.confirm (apps/api memberships, kv_app, `tenant.settings`, checker of the RUN) inserts it `open`.
--
-- THE FLAG (272.1; feature_flags row, INSERT … ON CONFLICT (key) DO NOTHING, the 0243 / 0269 / 0270 precedent; seed core/0009 carries the
--   same row, OFF):
--   run_batch_approval  PER TENANT (is_enabled + rules.tenant_ids, the settlement_cycles shape). apps/api RunBatchService.submit reads it
--                       FIRST: OFF ⇒ RUN_BATCH_APPROVAL_OFF (409, en/hi/gu) and nothing is read or written. ON for a tenant ⇒ a member
--                       holding `payout.prepare` may submit that tenant's open run batch (POST /v1/payouts/batches/:id/submit).
--
-- THE AGGREGATE (272.4) — platform_payout_batch_summary(): per (tenant, currency) the counts of batches by status (open,
--   pending_approval, approved, executing), the held total (Σ queued payouts inside open / pending_approval batches, bigint minor units,
--   with its currency) and the age in seconds of the oldest batch awaiting its checker. NO payee, bank account, user, maker, checker or
--   note column (272.5 asserts the result signature exactly). LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp,
--   REVOKE ALL FROM PUBLIC, EXECUTE to kv_admin ONLY. OWNER: like 0231 / 0232's definers it reads FORCE-RLS tables (payout_batches,
--   payouts) as the MIGRATION OWNER, so it sees every tenant only where that owner bypasses RLS (a superuser or BYPASSRLS owner, as on every
--   database these migrations have run on) — the standing PARTNER-0 owner question, unchanged. kv_admin's own SELECT on payout_batches is
--   unchanged and still sees no row without app.tenant_id (FOLLOW-12).
--
-- REVERSAL (hand-run; harmless while run_batch_approval is OFF, because OFF writes nothing):
--   REVOKE UPDATE (prepared_by, prepared_at) ON payout_batches FROM kv_app;
--   re-run 0270's 270.3 CREATE OR REPLACE FUNCTION assert_payout_batch_moves() block verbatim;
--   DROP FUNCTION platform_payout_batch_summary();
--   DELETE FROM feature_flags WHERE key = 'run_batch_approval';   -- (and seed core/0009's row)
--   A batch already submitted stays pending_approval with its maker: decide or let it be rejected through the tenant plane.
-- ==================================================================================================================

-- ------------------------------------------------------------------------------------------------------------------
-- 272.1  THE FLAG — OFF (Law 10)
-- ------------------------------------------------------------------------------------------------------------------
INSERT INTO feature_flags (key, description, is_enabled, rollout_pct, rules) VALUES
  ('run_batch_approval', 'PC-56 FOLLOW-15 R-1 (MONEY-ADJACENT; Law 9): a member of the organisation that owns a loan-disbursement or co-op run batch submits it (open -> pending_approval, prepared_by named) and a DIFFERENT member approves or rejects it through the payout desk. PER TENANT: switch on with is_enabled + rules.tenant_ids. OFF = POST /v1/payouts/batches/:id/submit answers RUN_BATCH_APPROVAL_OFF and nothing changes. The platform never signs. Migration 0272 carries the same row.', false, 100, '{}')
ON CONFLICT (key) DO NOTHING;

-- ------------------------------------------------------------------------------------------------------------------
-- 272.2  kv_app MAY NAME THE MAKER — two columns, written once by the submit (272.3 refuses every other write of them)
-- ------------------------------------------------------------------------------------------------------------------
GRANT UPDATE (prepared_by, prepared_at) ON payout_batches TO kv_app;   -- RunBatchRepository.submit: UPDATE … SET status, prepared_by, prepared_at, updated_at

-- ------------------------------------------------------------------------------------------------------------------
-- 272.3  THE BATCH TRIGGER — the run-batch submit edge, and nothing else
-- ------------------------------------------------------------------------------------------------------------------
-- Body guard: the live body must still be 0270's. If a later file changed it, this one would silently undo that change.
DO $$
DECLARE body text := pg_get_functiondef('assert_payout_batch_moves()'::regprocedure);
BEGIN
  IF position('WHEN ''open''             THEN NEW.status IN (''executing'', ''failed'')' IN body) = 0
     OR position('PAYOUT_BATCH_ILLEGAL_TRANSITION (0270)' IN body) = 0
     OR position('PAYOUT_BATCH_FROZEN_FIELD (0270)' IN body) = 0
     OR position('PAYOUT_BATCH_INSERT_NOT_DRAFT (0268)' IN body) = 0
     OR position('PAYOUT_BATCH_TERMINAL (0268)' IN body) = 0
     OR position('''approved'', ''returned'')' IN body) > 0
     OR position('(0272)' IN body) > 0 THEN
    RAISE EXCEPTION '0272: assert_payout_batch_moves() is no longer 0270''s body — re-derive 272.3 by hand';
  END IF;
END $$;

CREATE OR REPLACE FUNCTION assert_payout_batch_moves() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE legal boolean;
        submit boolean := false;   -- 0272 (FOLLOW-15 R-1): the run-batch submit, open → pending_approval with a named maker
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

  -- 0272 (FOLLOW-15 R-1) · THE RUN-BATCH SUBMIT — the money's owner names its maker. A loan-disbursement or co-op run batch is born
  -- 'open' with no maker (LoanDisbursementRepository / CoopPayoutRepository insertBatch). A live member of THAT batch's tenant submits it:
  -- ONE UPDATE that moves open → pending_approval and writes prepared_by (the member) and prepared_at (now()) from NULL, once. Nothing
  -- else about the batch may change in it (the rules below still hold), and nothing else may write prepared_by / prepared_at, ever.
  -- payout-batch.state.ts RUN_BATCH_SUBMIT_EDGE is this edge; follow15-owner-signs.spec.ts compares the two. The checker is the EXISTING
  -- tenant-plane decision (pending_approval → approved | rejected; ck_payout_batch_maker_ne_checker binds it) — and, for a run batch,
  -- the checker too must be a live member of the money's owner (the lender rule, below).
  -- Evaluated only for that one move, so no other writer (kv_relay's close, kv_admin's preflight record) reads anything new.
  IF OLD.status = 'open' AND NEW.status = 'pending_approval' THEN
    submit := OLD.tenant_id IS NOT NULL
              AND (OLD.batch_type = 'loan_disbursement' OR left(OLD.batch_type, 5) = 'coop_')
              AND OLD.prepared_by IS NULL AND OLD.prepared_at IS NULL
              AND NEW.prepared_by IS NOT NULL AND NEW.prepared_at IS NOT DISTINCT FROM now()
              -- lead (Law 9 sign-off): an app session names ITSELF as the maker, never another member (app.user_id is the request's person)
              AND (current_user <> 'kv_app' OR NEW.prepared_by::text = current_setting('app.user_id', true))
              AND EXISTS (SELECT 1 FROM user_tenant_roles utr
                           WHERE utr.user_id = NEW.prepared_by AND utr.tenant_id = OLD.tenant_id AND utr.is_active AND utr.deleted_at IS NULL)
              AND NOT EXISTS (SELECT 1 FROM tenant_member_suspensions kvs
                               WHERE kvs.tenant_id = OLD.tenant_id AND kvs.user_id = NEW.prepared_by AND kvs.lifted_at IS NULL AND kvs.deleted_at IS NULL);
    submit := COALESCE(submit, false);
  END IF;

  -- 0272 · THE LENDER RULE, the checker's half: a loan-disbursement or co-op run batch is DECIDED (pending_approval → approved | rejected)
  -- only by a live member of its own tenant — the organisation whose money it is (a lender's or a platform person is never one). Evaluated
  -- only for that decision of a run batch; every other batch type's decision is unchanged.
  IF OLD.status = 'pending_approval' AND NEW.status IN ('approved', 'rejected') AND OLD.tenant_id IS NOT NULL
     AND (OLD.batch_type = 'loan_disbursement' OR left(OLD.batch_type, 5) = 'coop_')
     AND NOT COALESCE(NEW.decided_by IS NOT NULL
              -- lead (Law 9 sign-off): an app session signs as ITSELF, never in another member's name
              AND (current_user <> 'kv_app' OR NEW.decided_by::text = current_setting('app.user_id', true))
              AND EXISTS (SELECT 1 FROM user_tenant_roles utr
                           WHERE utr.user_id = NEW.decided_by AND utr.tenant_id = OLD.tenant_id AND utr.is_active AND utr.deleted_at IS NULL)
              AND NOT EXISTS (SELECT 1 FROM tenant_member_suspensions kvs
                               WHERE kvs.tenant_id = OLD.tenant_id AND kvs.user_id = NEW.decided_by AND kvs.lifted_at IS NULL AND kvs.deleted_at IS NULL),
              false) THEN
    RAISE EXCEPTION 'payout batch %: a run batch is decided only by a live member of the organisation that owns its money — RUN_BATCH_CHECKER_NOT_MEMBER (0272)',
      OLD.id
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
    -- 0272: the ONE conditioned edge — open → pending_approval is legal only as the submit above (a bare move, a move by a stranger to the
    -- tenant, a non-run batch or a second naming is refused by name).
    IF NOT legal AND OLD.status = 'open' AND NEW.status = 'pending_approval' THEN
      IF NOT submit THEN
        RAISE EXCEPTION 'payout batch %: open -> pending_approval is the run-batch submit only (a loan_disbursement / coop_* batch; prepared_by a live member of its tenant and prepared_at now(), both written once from NULL) — PAYOUT_BATCH_ILLEGAL_TRANSITION (0272)',
          OLD.id
          USING ERRCODE = 'check_violation';
      END IF;
      legal := true;
    END IF;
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
     OR ((NEW.prepared_by IS DISTINCT FROM OLD.prepared_by OR NEW.prepared_at IS DISTINCT FROM OLD.prepared_at) AND NOT submit)   -- 0272: the submit names the maker, once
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
-- 272.4  THE PLATFORM COUNTS — aggregates only (R-2)
-- ------------------------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION platform_payout_batch_summary()
RETURNS TABLE (tenant_id uuid, open_count bigint, pending_approval_count bigint, approved_count bigint, executing_count bigint,
               held_minor bigint, currency_code char(3), oldest_pending_seconds bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  WITH live AS (
    SELECT b.id, b.tenant_id, b.status, b.prepared_at
      FROM public.payout_batches b
     WHERE b.tenant_id IS NOT NULL AND b.status IN ('open', 'pending_approval', 'approved', 'executing')),
  counts AS (
    SELECT l.tenant_id,
           count(*) FILTER (WHERE l.status = 'open')             AS open_count,
           count(*) FILTER (WHERE l.status = 'pending_approval') AS pending_approval_count,
           count(*) FILTER (WHERE l.status = 'approved')         AS approved_count,
           count(*) FILTER (WHERE l.status = 'executing')        AS executing_count,
           floor(extract(epoch FROM now() - min(l.prepared_at) FILTER (WHERE l.status = 'pending_approval')))::bigint AS oldest_pending_seconds
      FROM live l GROUP BY l.tenant_id),
  held AS (
    SELECT l.tenant_id, p.currency_code, sum(p.amount_minor)::bigint AS held_minor
      FROM live l JOIN public.payouts p ON p.batch_id = l.id AND p.tenant_id = l.tenant_id
     WHERE l.status IN ('open', 'pending_approval') AND p.status = 'queued'
     GROUP BY l.tenant_id, p.currency_code)
  SELECT c.tenant_id, c.open_count, c.pending_approval_count, c.approved_count, c.executing_count,
         COALESCE(h.held_minor, 0)::bigint, h.currency_code, c.oldest_pending_seconds
    FROM counts c LEFT JOIN held h ON h.tenant_id = c.tenant_id
   ORDER BY c.oldest_pending_seconds DESC NULLS LAST, c.tenant_id, h.currency_code
$$;
REVOKE ALL ON FUNCTION platform_payout_batch_summary() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform_payout_batch_summary() TO kv_admin;
COMMENT ON FUNCTION platform_payout_batch_summary() IS
  'PC-56 FOLLOW-15 R-2 (0272): the platform console''s view of payout batches — per (tenant, currency) counts by status (open, pending_approval, approved, executing), the held total (queued payouts inside open / pending_approval batches, bigint minor units + currency) and the oldest pending age in seconds. Aggregates only: no payee, bank, user or note. EXECUTE: kv_admin only; every call is audited by admin-api (payout.batch_summary_read).';

-- ------------------------------------------------------------------------------------------------------------------
-- 272.5  SELF-CHECK
-- ------------------------------------------------------------------------------------------------------------------
DO $$
DECLARE
  got text[];
  body text := pg_get_functiondef('assert_payout_batch_moves()'::regprocedure);
  flag text;
  r text;
BEGIN
  -- kv_app on payout_batches: UPDATE is exactly 0268's eight columns plus the submit's two
  SELECT array_agg(a.attname::text ORDER BY a.attname) INTO got FROM pg_attribute a
   WHERE a.attrelid = 'payout_batches'::regclass AND a.attnum > 0 AND NOT a.attisdropped
     AND has_column_privilege('kv_app', 'payout_batches', a.attname, 'UPDATE');
  IF got IS DISTINCT FROM ARRAY['count', 'decided_at', 'decided_by', 'decision_note', 'items_total_minor', 'preflight', 'prepared_at',
                                'prepared_by', 'status', 'updated_at'] THEN
    RAISE EXCEPTION '0272: kv_app UPDATE on payout_batches is % — expected 0268''s eight columns plus prepared_by, prepared_at', got;
  END IF;
  IF has_table_privilege('kv_app', 'payout_batches', 'UPDATE') OR has_table_privilege('kv_admin', 'payout_batches', 'INSERT') THEN
    RAISE EXCEPTION '0272: a table-wide write on payout_batches appeared';
  END IF;

  -- the trigger: 0270's body plus the submit edge; the admin edges stay gone
  IF position('WHEN ''open''             THEN NEW.status IN (''executing'', ''failed'')' IN body) = 0
     OR position('''approved'', ''returned'')' IN body) > 0
     OR position('PAYOUT_BATCH_ILLEGAL_TRANSITION (0272)' IN body) = 0
     OR position('PAYOUT_BATCH_ILLEGAL_TRANSITION (0270)' IN body) = 0
     OR position('PAYOUT_BATCH_FROZEN_FIELD (0270)' IN body) = 0
     OR position('AND NOT submit)' IN body) = 0
     OR position('RUN_BATCH_CHECKER_NOT_MEMBER (0272)' IN body) = 0
     OR NOT EXISTS (SELECT 1 FROM pg_trigger t WHERE t.tgrelid = 'payout_batches'::regclass AND t.tgname = 'trg_payout_batch_moves'
                      AND t.tgfoid = 'assert_payout_batch_moves()'::regprocedure AND t.tgenabled = 'O')
     OR NOT EXISTS (SELECT 1 FROM pg_proc WHERE oid = 'assert_payout_batch_moves()'::regprocedure
                      AND proconfig @> ARRAY['search_path=public, pg_temp']) THEN
    RAISE EXCEPTION '0272: assert_payout_batch_moves() did not land as 0272''s body on an enabled trg_payout_batch_moves';
  END IF;

  -- the definer: pinned, PUBLIC cannot run it, kv_admin alone can
  IF NOT EXISTS (SELECT 1 FROM pg_proc WHERE oid = 'platform_payout_batch_summary()'::regprocedure
                  AND prosecdef AND provolatile = 's' AND proconfig @> ARRAY['search_path=public, pg_temp']) THEN
    RAISE EXCEPTION '0272: platform_payout_batch_summary() is not a STABLE SECURITY DEFINER with search_path pinned';
  END IF;
  IF has_function_privilege('public', 'platform_payout_batch_summary()', 'EXECUTE')
     OR NOT has_function_privilege('kv_admin', 'platform_payout_batch_summary()', 'EXECUTE') THEN
    RAISE EXCEPTION '0272: platform_payout_batch_summary() must be executable by kv_admin and not by PUBLIC';
  END IF;
  FOREACH r IN ARRAY ARRAY['kv_app', 'kv_relay', 'kv_wallet', 'kv_readonly', 'kv_partner'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) AND has_function_privilege(r, 'platform_payout_batch_summary()', 'EXECUTE') THEN
      RAISE EXCEPTION '0272: % may execute platform_payout_batch_summary()', r;
    END IF;
  END LOOP;
  -- its result is aggregates only — the exact signature (a payee / bank / user / note column would fail here)
  SELECT array_agg(n ORDER BY o) INTO got FROM (
    SELECT n, o FROM pg_proc p, unnest(p.proargnames, p.proargmodes::text[]) WITH ORDINALITY AS x(n, m, o)
     WHERE p.oid = 'platform_payout_batch_summary()'::regprocedure AND m = 't') s;
  IF got IS DISTINCT FROM ARRAY['tenant_id', 'open_count', 'pending_approval_count', 'approved_count', 'executing_count', 'held_minor',
                                'currency_code', 'oldest_pending_seconds'] THEN
    RAISE EXCEPTION '0272: platform_payout_batch_summary() returns % — aggregates only, exactly the eight named columns', got;
  END IF;

  -- no RLS policy lets kv_admin read batch or payout rows across tenants (R-2: no broad cross-tenant read)
  IF EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename IN ('payout_batches', 'payouts')
              AND ('kv_admin' = ANY (roles) OR qual ILIKE '%kv_admin%')) THEN
    RAISE EXCEPTION '0272: a policy on payout_batches / payouts names kv_admin';
  END IF;

  -- the new flag exists, OFF (Law 10)
  SELECT is_enabled::text || '/' || rollout_pct::text || '/' || rules::text INTO flag FROM feature_flags
   WHERE key = 'run_batch_approval' AND deleted_at IS NULL;
  IF flag IS DISTINCT FROM 'false/100/{}' THEN
    RAISE EXCEPTION '0272: run_batch_approval is % — expected present and OFF (false/100/{})', flag;
  END IF;
END $$;
