-- ==================================================================================================================
-- MIGRATION 0273 — PC-56 FOLLOW-16 · A RUN BATCH KEEPS THE SAME CLOCK.
--   F15-1  an approved loan-disbursement or co-op run batch follows the same payout clock as every other batch: its submit
--          (open → pending_approval, 0272) now also sets cut_off_at and execute_at, written ONCE, from NULL, in that move only.
--   F15-3  is code only (admin-api settlement-oversight reads 0272's platform_payout_batch_summary()): no SQL here.
-- (Brief `wave-reports/brief_follow16.md` §D; the lead's decisions under the founder's delegation of 2026-12-06. His to confirm or reopen.)
--
-- **MONEY-ADJACENT — LAW 9, ON THE FOUNDER'S LIST (the lead signs).** This file moves no money, writes no ledger row, calls no wallet and
-- widens no CHECK. It makes a run batch WAIT LONGER, never shorter: before it, a submitted run batch had execute_at NULL, which the claim
-- (PayoutRepository.claimQueued), the close and 0257's payouts trigger all read as "as soon as approved". What it changes on a money table:
--   • kv_app may UPDATE payout_batches.cut_off_at and execute_at (273.1) — needed: the submit is a kv_app UPDATE and kv_app held no
--     privilege on either column. 273.2 confines the grant to the submit: any other write of either column is PAYOUT_BATCH_FROZEN_FIELD.
--     (HARDEN-2's pin "execute_at pulled earlier as kv_app → 42501" becomes 23514 PAYOUT_BATCH_EXECUTE_AT_EARLIER: the refusal is kept,
--     by name, one layer later — the trigger, which binds the owner too. Recorded for the founder.)
--   • the submit shape (0272) gains its clock: OLD.cut_off_at / OLD.execute_at NULL; NEW both set; cut_off_at <= execute_at; the
--     cut-off still ahead of now(). A submit without the clock is refused (PAYOUT_BATCH_ILLEGAL_TRANSITION (0272) — the same named edge).
-- NOT CHANGED: 0268's "execute_at never moves earlier (nor to NULL)" — a NULL becoming a time is later, not earlier, and that rule still
-- reads OLD.execute_at IS NOT NULL first; every frozen field, every arm of the machine, ck_payout_batch_plane, ck_payout_batch_maker_ne_checker,
-- uq_payout_batch_pending; open → approved | returned stay refused; the platform signs nothing.
-- Runner: db/scripts/migrate.js wraps this file in ONE transaction and records it in schema_migrations.
-- NEVER edit an applied migration — add a new numbered one. (0001–0272 are applied; nothing here edits them. 273.2 RE-CREATES 0272's
-- assert_payout_batch_moves() after asserting the live body is still 0272's — the 0257 / 0260 / 0268 / 0270 / 0272 pattern. Every line of
-- 0272's body is kept, its messages and their tags included (the 0272 submit refusal's text names the clock, its code unchanged); the 0273
-- additions — the clock in the submit shape and the frozen-field exception for the two columns — are marked in place.)
--
-- THE SURVEY (how a NORMAL tenant batch gets its clock; build_follow16_notes.md §1):
--   apps/api payments PayoutApprovalService.prepare (POST /v1/payouts/batches, `payout.prepare`): the MAKER names `executeAt` (ISO with an
--   offset, PreparePayoutBatchSchema — no wall-clock default in the backend); the cut-off is executeAt − the tenant setting
--   `payouts.batch_cut_off_minutes` (DEFAULT_CUT_OFF_MINUTES when unset or unreadable), computed by domain batchWindow, which refuses a
--   cut-off already past (PAYOUT_BATCH_WINDOW_TOO_SOON). Both are written AT INSERT (insertPending) and frozen thereafter (0268). The
--   executor reads them: claimQueued / closeCandidates take an approved batch only once execute_at <= now(); decide refuses after the
--   cut-off (PAYOUT_BATCH_LOCKED). The run-batch submit now calls the SAME function (payoutBatchWindow) with the same setting.
--
-- REVERSAL (hand-run; harmless while run_batch_approval is OFF, because OFF writes nothing):
--   REVOKE UPDATE (cut_off_at, execute_at) ON payout_batches FROM kv_app;
--   re-run 0272's 272.3 CREATE OR REPLACE FUNCTION assert_payout_batch_moves() block verbatim;
--   and revert RunBatchService.submit / PayoutBatchRepository.submitRunBatch together (0272's body refuses a submit that writes the clock).
--   A batch already submitted keeps its clock (frozen): it pays at execute_at, or is decided / locks at its cut-off like any other.
-- ==================================================================================================================

-- ------------------------------------------------------------------------------------------------------------------
-- 273.1  kv_app MAY SET A RUN BATCH'S CLOCK — two columns, written once by the submit (273.2 refuses every other write of them)
-- ------------------------------------------------------------------------------------------------------------------
GRANT UPDATE (cut_off_at, execute_at) ON payout_batches TO kv_app;   -- PayoutBatchRepository.submitRunBatch: UPDATE … SET status, prepared_by, prepared_at, cut_off_at, execute_at, updated_at

-- ------------------------------------------------------------------------------------------------------------------
-- 273.2  THE BATCH TRIGGER — the submit shape gains the clock, and nothing else
-- ------------------------------------------------------------------------------------------------------------------
-- Body guard: the live body must still be 0272's. If a later file changed it, this one would silently undo that change.
DO $$
DECLARE body text := pg_get_functiondef('assert_payout_batch_moves()'::regprocedure);
BEGIN
  IF position('PAYOUT_BATCH_ILLEGAL_TRANSITION (0272)' IN body) = 0
     OR position('RUN_BATCH_CHECKER_NOT_MEMBER (0272)' IN body) = 0
     OR position('AND NOT submit)' IN body) = 0
     OR position('WHEN ''open''             THEN NEW.status IN (''executing'', ''failed'')' IN body) = 0
     OR position('PAYOUT_BATCH_ILLEGAL_TRANSITION (0270)' IN body) = 0
     OR position('PAYOUT_BATCH_FROZEN_FIELD (0270)' IN body) = 0
     OR position('PAYOUT_BATCH_EXECUTE_AT_EARLIER (0268)' IN body) = 0
     OR position('''approved'', ''returned'')' IN body) > 0
     OR position('(0273)' IN body) > 0
     OR position('OR NEW.cut_off_at IS DISTINCT FROM OLD.cut_off_at OR NEW.execute_at IS DISTINCT FROM OLD.execute_at' IN body) = 0 THEN
    RAISE EXCEPTION '0273: assert_payout_batch_moves() is no longer 0272''s body — re-derive 273.2 by hand';
  END IF;
END $$;

CREATE OR REPLACE FUNCTION assert_payout_batch_moves() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE legal boolean;
        submit boolean := false;   -- 0272 (FOLLOW-15 R-1): the run-batch submit, open → pending_approval with a named maker
                                   -- 0273 (FOLLOW-16 F15-1): … and the batch's payout clock (cut_off_at, execute_at) set in the same move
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
              -- 0273 (FOLLOW-16 F15-1) · THE SAME PAYOUT CLOCK AS EVERY OTHER BATCH: the submit writes cut_off_at and execute_at once, from
              -- NULL, both set, the cut-off not after the execution and not already past (domain batchWindow's PAYOUT_BATCH_WINDOW_TOO_SOON,
              -- on the database clock). A submit that leaves them NULL is refused: NULL means "as soon as approved".
              AND OLD.cut_off_at IS NULL AND OLD.execute_at IS NULL
              AND NEW.cut_off_at IS NOT NULL AND NEW.execute_at IS NOT NULL
              AND NEW.cut_off_at <= NEW.execute_at AND NEW.cut_off_at > now()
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
        RAISE EXCEPTION 'payout batch %: open -> pending_approval is the run-batch submit only (a loan_disbursement / coop_* batch; prepared_by a live member of its tenant and prepared_at now(), both written once from NULL; cut_off_at <= execute_at, the cut-off still ahead, both written once from NULL (0273)) — PAYOUT_BATCH_ILLEGAL_TRANSITION (0272)',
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
  -- 0273: a run batch's cut_off_at / execute_at are born NULL and set ONCE, by the submit above (NULL → a time is never earlier).
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id OR NEW.batch_type IS DISTINCT FROM OLD.batch_type
     OR ((NEW.prepared_by IS DISTINCT FROM OLD.prepared_by OR NEW.prepared_at IS DISTINCT FROM OLD.prepared_at) AND NOT submit)   -- 0272: the submit names the maker, once
     OR ((NEW.cut_off_at IS DISTINCT FROM OLD.cut_off_at OR NEW.execute_at IS DISTINCT FROM OLD.execute_at) AND NOT submit)   -- 0273: the submit sets the clock, once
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
-- 273.3  SELF-CHECK
-- ------------------------------------------------------------------------------------------------------------------
DO $$
DECLARE
  got text[];
  body text := pg_get_functiondef('assert_payout_batch_moves()'::regprocedure);
BEGIN
  -- kv_app on payout_batches: UPDATE is exactly 0272's ten columns plus the clock's two; still no table-wide write
  SELECT array_agg(a.attname::text ORDER BY a.attname) INTO got FROM pg_attribute a
   WHERE a.attrelid = 'payout_batches'::regclass AND a.attnum > 0 AND NOT a.attisdropped
     AND has_column_privilege('kv_app', 'payout_batches', a.attname, 'UPDATE');
  IF got IS DISTINCT FROM ARRAY['count', 'cut_off_at', 'decided_at', 'decided_by', 'decision_note', 'execute_at', 'items_total_minor',
                                'preflight', 'prepared_at', 'prepared_by', 'status', 'updated_at'] THEN
    RAISE EXCEPTION '0273: kv_app UPDATE on payout_batches is % — expected 0272''s ten columns plus cut_off_at, execute_at', got;
  END IF;
  IF has_table_privilege('kv_app', 'payout_batches', 'UPDATE') OR has_table_privilege('kv_admin', 'payout_batches', 'INSERT') THEN
    RAISE EXCEPTION '0273: a table-wide write on payout_batches appeared';
  END IF;
  -- nobody else gained the clock: kv_relay, kv_admin, kv_wallet, kv_readonly hold no UPDATE on either column
  IF EXISTS (SELECT 1 FROM pg_roles r, unnest(ARRAY['cut_off_at', 'execute_at']) c(col)
              WHERE r.rolname IN ('kv_relay', 'kv_admin', 'kv_wallet', 'kv_readonly', 'kv_partner')
                AND has_column_privilege(r.rolname, 'payout_batches', c.col, 'UPDATE')) THEN
    RAISE EXCEPTION '0273: a role other than kv_app may UPDATE payout_batches.cut_off_at / execute_at';
  END IF;

  -- the trigger: 0272's body plus the clock in the submit shape; the clock is frozen for every other write; the earlier-rule is kept
  IF position('AND OLD.cut_off_at IS NULL AND OLD.execute_at IS NULL' IN body) = 0
     OR position('AND NEW.cut_off_at IS NOT NULL AND NEW.execute_at IS NOT NULL' IN body) = 0
     OR position('AND NEW.cut_off_at <= NEW.execute_at AND NEW.cut_off_at > now()' IN body) = 0
     OR position('OR ((NEW.cut_off_at IS DISTINCT FROM OLD.cut_off_at OR NEW.execute_at IS DISTINCT FROM OLD.execute_at) AND NOT submit)' IN body) = 0
     OR position('OR NEW.cut_off_at IS DISTINCT FROM OLD.cut_off_at OR NEW.execute_at IS DISTINCT FROM OLD.execute_at' IN body) > 0
     OR position('IF OLD.execute_at IS NOT NULL AND (NEW.execute_at IS NULL OR NEW.execute_at < OLD.execute_at) THEN' IN body) = 0
     OR position('PAYOUT_BATCH_ILLEGAL_TRANSITION (0272)' IN body) = 0
     OR position('RUN_BATCH_CHECKER_NOT_MEMBER (0272)' IN body) = 0
     OR position('AND NOT submit)   -- 0272' IN body) = 0
     OR position('WHEN ''open''             THEN NEW.status IN (''executing'', ''failed'')' IN body) = 0
     OR position('''approved'', ''returned'')' IN body) > 0
     OR NOT EXISTS (SELECT 1 FROM pg_trigger t WHERE t.tgrelid = 'payout_batches'::regclass AND t.tgname = 'trg_payout_batch_moves'
                      AND t.tgfoid = 'assert_payout_batch_moves()'::regprocedure AND t.tgenabled = 'O')
     OR NOT EXISTS (SELECT 1 FROM pg_proc WHERE oid = 'assert_payout_batch_moves()'::regprocedure
                      AND proconfig @> ARRAY['search_path=public, pg_temp']) THEN
    RAISE EXCEPTION '0273: assert_payout_batch_moves() did not land as 0273''s body on an enabled trg_payout_batch_moves';
  END IF;
END $$;
