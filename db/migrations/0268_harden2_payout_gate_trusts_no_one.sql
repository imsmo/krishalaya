-- ==================================================================================================================
-- MIGRATION 0268 — PC-56 HARDEN-2 · THE PAYOUT GATE TRUSTS NO ONE, AGAIN (a payout never returns to the queue; the two-person rule
-- everywhere; search_path on every trigger function; the remaining REVIEW-2 MEDIUM items and the open REVIEW-1 items).
-- Runner: db/scripts/migrate.js wraps this file in ONE transaction and records it in schema_migrations.
-- NEVER edit an applied migration — add a new numbered one. (0001–0267 are applied; nothing here edits them. 268.1, 268.6 and 268.7
-- RE-CREATE functions of 0260, 0261 and 0262 after asserting the live body is still theirs — the 0257 / 0260 pattern.)
-- REFUSING DIRECTION ONLY: every statement below removes a power or adds a refusal. NO money movement, NO ledger posting shape,
-- NO flag, NO widened grant. wallet-service is untouched. The one row-writing step (268.9b) ADDS an approved template version with
-- the SAME words as 0252's version 1, to name its approver; nothing a user receives changes.
-- LISTED FOR CODEOWNERS / THE FOUNDER'S REVIEW (Law 9): it re-creates the payout gate and narrows the grants on payout_batches.
-- ==================================================================================================================
--
-- WHY (wave-reports/review2/LAW9_REVIEW_2.md; brief_harden2.md decisions H2-1 … H2-10):
--   R2-H1 (HIGH)  0260's gate returned at once when OLD.status <> 'queued', so a move BACK INTO 'queued' was never judged. kv_relay
--                 (status grant, BYPASSRLS) could re-queue a reversed or cancelled payout whose money was already returned; kv_app could
--                 re-queue a failed one into any tenant's approved batch in the same UPDATE.
--   R2-H2 (HIGH)  payout_batches — the table the gate trusts for the two-person rule — had no guard: table-wide INSERT/UPDATE for
--                 kv_app, kv_relay and kv_admin, and a maker ≠ checker CHECK that one UPDATE could switch off by nulling the
--                 threshold. G1-F9 / R-4 (decided by the lead): money out ALWAYS needs two people.
--   R2-M3         invoker trigger functions on money tables read unqualified tables with no search_path (TEMP shadow).
--   R2-M4         the bank-details freeze rests on penny_validation_id, which kv_app could clear.
--   R2-M5         a payout's bank_account_id was never bound to the payout's payee.
--   R2-M6         an erasure request could be marked completed without the executor; a tenant could reject a member's request.
--   R2-M7         0262's trigger did not fire on user_id / tenant_id: a seated desk seat could be re-pointed.
--   R2-L3         kv_relay held table-wide UPDATE on subscriptions (price_minor included).
--   0252          sms_spend_daily writable table-wide by kv_app; the money-notice versions approved with no named approver.
--   0174 / R2-L1  ck_payout_batch_approval_evidence still NOT VALID.
--
-- THE SURVEY (wave-reports/build_harden2_notes.md has the full tables; every writer, the role it runs as, the columns it sets):
--   payout_batches INSERT  kv_app  PayoutBatchRepository.insertPending (pending_approval: id, tenant_id, batch_type, total_minor, count,
--                                  status, prepared_by, prepared_at, cut_off_at, execute_at, checker_threshold_minor, items_total_minor);
--                                  LoanDisbursementRepository.insertBatch, CoopPayoutRepository.insertBatch ('open': id, tenant_id,
--                                  batch_type, total_minor, count, status). kv_relay: NONE (runBatch was deleted, FOLLOW-1a). kv_admin: NONE.
--   payout_batches UPDATE  kv_app  setItemsTotal (items_total_minor, count, updated_at); recordDecision (status, decided_by, decided_at,
--                                  decision_note, preflight, updated_at).
--                          kv_relay PayoutBatchRepository.update — the batch close (total_minor, count, status, executed_at, updated_at).
--                          kv_admin payout-ops approveBatch / returnBatch / recordPreflight (status, approved_by_admin_id, approved_at,
--                                  returned_by_admin_id, returned_at, return_reason, preflight, preflight_at, updated_at).
--   payouts status moves   the entity persists ONCE after several in-memory steps: execute() on a claimed payout writes processing →
--                          success, or processing → failed → reversed as ONE UPDATE (payout.service.ts markFailed + reverse;
--                          razorpay-webhook.handler.ts the same); on a never-claimed payout it starts from queued. requeueFailed
--                          (W145 Retry) writes failed → queued with batch_id → NULL. Nothing else writes payouts.status.
--
-- WHAT IS TRUE AFTER THIS FILE:
--   268.1  assert_payout_batch_approved() re-created (body-guarded against 0260). EVERY status change is judged against the payout
--          state machine of apps/api/src/modules/payments/domain/payout.state.ts (PAYOUT_TRANSITIONS, line 17): a single UPDATE may persist
--          several of the machine's steps at once (the entity takes them in memory and persists once), but never THROUGH 'queued',
--          and the only way INTO 'queued' after INSERT is the machine's own edge failed → queued, with batch_id cleared to NULL.
--          reversed and cancelled never move. Refusal: 23514 PAYOUT_ILLEGAL_TRANSITION. 0260's OLD/NEW, batch and destination rules
--          are kept; the immutable-field rule now also holds on the way back into the queue; a batch_id change is one of exactly
--          three shapes (ATTACH NULL → a pending_approval batch of the SAME tenant, RELEASE a rejected batch → NULL, REQUEUE
--          failed → queued → NULL). R2-M5: on every paying exit from queued the destination must be the payee's own
--          (kv_payout_destination_owned, a narrow definer: kv_relay holds nothing on bank_accounts).
--          assert_payout_insert_queued() re-created: born queued (0260), unbatched or in a batch that is still a draft ('open' — the
--          loan / co-op runs — or 'pending_approval') of the SAME tenant, to the payee's own account.
--   268.2  payout_batches: the maker ≠ checker CHECK is unconditional (decided_by IS NULL, or prepared_by is set and differs) —
--          added NOT VALID, preflight-counted, VALIDATED when nothing violates it. A state trigger mirrors
--          apps/api/src/modules/payments/domain/payout-batch.state.ts (PAYOUT_BATCH_TRANSITIONS, line 22) plus the three edges real code writes and
--          the file does not list (named below). Frozen after INSERT: tenant_id, batch_type, prepared_by, prepared_at, cut_off_at,
--          checker_threshold_minor, created_at, created_by, deleted_at, opened_by_admin_id; execute_at never moves (earlier: its own
--          name); items_total_minor is written ONCE, from its birth 0, while pending_approval (prepare's setItemsTotal); a
--          decision's evidence is written once, by the decision; a terminal batch never changes. A batch is born open or
--          pending_approval and undecided. Grants: column-level per writer, from the survey (kv_relay and kv_admin lose INSERT).
--   268.3  every plpgsql trigger function in public (not an extension's) gets SET search_path = public, pg_temp — generated from the
--          catalogue, then asserted.
--   268.4  penny_validation_id, once set, is never cleared — except by the DPDP erasure (deleted_at set in the same UPDATE, 0260's rule).
--   268.6  data_subject_requests: an erasure becomes completed only through the executor (the table owner, i.e. 0245/0256's SECURITY
--          DEFINER); kv_relay only starts a request (open → in_progress); kv_app moves only its own session person's request
--          (start, complete a portability export, withdraw); a tenant can no longer reject a member's request.
--   268.7  user_tenant_roles: 0262's trigger also fires on user_id and tenant_id, and both are frozen for everyone.
--   268.8  kv_relay on subscriptions: UPDATE on exactly the plan-change job's seven columns; INSERT revoked (no kv_relay writer).
--   268.9  sms_spend_daily: kv_app column grants (INSERT day/scope; UPDATE the counters and stamps); a trigger keeps the key immutable,
--          lets counters only grow except by the release shape, sets each alert stamp once, refuses DELETE. The 0252 money-notice
--          versions get a version 2 with the same words, naming their approver.
--   268.10 ck_payout_batch_approval_evidence VALIDATED after a preflight count.
--
-- HOW TO PROVE IT: the self-assertions below run inside this file; then
--   apps/api/src/modules/payments/__tests__/harden2-payout-gate.integration.spec.ts (one test per REVIEW-2 probe, the exhaustive
--   transition matrices for payouts and batches generated from the exported state tables, the grant table) and
--   apps/api/src/modules/payments/__tests__/harden2-0268.spec.ts (static: the matrices in this file equal the state files).
--
-- REVERSAL (hand-run, in this order): re-run 0260's 260.2 CREATE OR REPLACE FUNCTION blocks verbatim; DROP TRIGGER
--   trg_payout_batch_moves, trg_sms_spend_daily_rules, trg_sms_spend_daily_no_delete, trg_bank_accounts_penny_id_kept and their
--   functions; DROP FUNCTION kv_payout_destination_owned; re-run 0261's 261.2 assert_dsr_moves and 0262's 262.1 blocks verbatim;
--   re-add 0143's ck_payout_batch_maker_ne_checker; re-grant what 268.2 / 268.8 / 268.9 revoked (the "before" ACLs are in the notes).
-- ==================================================================================================================

-- ------------------------------------------------------------------------------------------------------------------
-- 268.0  PREFLIGHT NOTICE — counts only; NOTHING rewritten
-- ------------------------------------------------------------------------------------------------------------------
DO $$
DECLARE n_self int; n_evidence int; n_requeued int; n_not_owned int; n_open_attached int;
BEGIN
  SELECT count(*) INTO n_self FROM payout_batches WHERE decided_by IS NOT NULL AND (prepared_by IS NULL OR decided_by = prepared_by);
  SELECT count(*) INTO n_evidence FROM payout_batches
   WHERE NOT ((status IN ('approved', 'executing', 'executed')
               AND ((approved_by_admin_id IS NOT NULL AND approved_at IS NOT NULL) OR (decided_by IS NOT NULL AND decided_at IS NOT NULL)))
              OR status IN ('open', 'pending_approval', 'rejected', 'expired', 'returned', 'failed'));
  SELECT count(*) INTO n_requeued FROM payouts WHERE status = 'queued' AND batch_id IS NOT NULL
     AND EXISTS (SELECT 1 FROM payout_batches b WHERE b.id = payouts.batch_id AND b.tenant_id IS DISTINCT FROM payouts.tenant_id);
  SELECT count(*) INTO n_not_owned FROM payouts p JOIN bank_accounts ba ON ba.id = p.bank_account_id
   WHERE p.status = 'queued'
     AND NOT CASE WHEN p.user_id IS NOT NULL THEN ba.user_id = p.user_id ELSE ba.user_id IS NULL AND ba.tenant_id = p.tenant_id END;
  SELECT count(*) INTO n_open_attached FROM payouts p JOIN payout_batches b ON b.id = p.batch_id WHERE p.status = 'queued' AND b.status = 'open';
  RAISE NOTICE '0268 (HARDEN-2) preflight: % batch(es) decided by their own maker (or with no maker); % batch(es) violating ck_payout_batch_approval_evidence; % queued payout(s) in another tenant''s batch; % queued payout(s) to an account that is not the payee''s; % queued payout(s) in an open batch. Nothing rewritten.',
    n_self, n_evidence, n_requeued, n_not_owned, n_open_attached;
END $$;

-- ------------------------------------------------------------------------------------------------------------------
-- 268.5 (first: 268.1 calls it)  the destination is the payee's own (R2-M5)
-- ------------------------------------------------------------------------------------------------------------------
-- A payout to a PERSON (user_id set) goes to an account of that person; a payout to the organisation (user_id NULL) goes to a
-- tenant-level account (bank_accounts.user_id NULL) of that tenant. bank_accounts has CHECK (user_id IS NOT NULL OR tenant_id IS NOT NULL)
-- (0003). A SECURITY DEFINER because the claim runs as kv_relay, which holds no privilege on bank_accounts (0078) and must not, and
-- because kv_app's RLS would hide the account it is asked about. It answers yes / no only.
CREATE OR REPLACE FUNCTION kv_payout_destination_owned(p_bank_account_id uuid, p_user_id uuid, p_tenant_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.bank_accounts b
     WHERE b.id = p_bank_account_id
       AND CASE WHEN p_user_id IS NOT NULL THEN b.user_id = p_user_id
                ELSE b.user_id IS NULL AND b.tenant_id = p_tenant_id END)
$$;
REVOKE ALL ON FUNCTION kv_payout_destination_owned(uuid, uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION kv_payout_destination_owned(uuid, uuid, uuid) TO kv_app, kv_relay;
COMMENT ON FUNCTION kv_payout_destination_owned(uuid, uuid, uuid) IS
  'PC-56 HARDEN-2 (0268, R2-M5): may this payout''s money go to this account — is it the payee''s own (the person''s, or for an organisation payout a tenant-level account of that tenant)? Read by the payout gate on INSERT and on every paying exit from queued. Yes / no only.';

-- ------------------------------------------------------------------------------------------------------------------
-- 268.1  THE PAYOUT GATE JUDGES EVERY STATUS CHANGE (R2-H1)
-- ------------------------------------------------------------------------------------------------------------------
-- Body guard: the live bodies must still be 0260's. If a later file changed them, this one would silently undo that change.
DO $$
DECLARE body text := pg_get_functiondef('assert_payout_batch_approved()'::regprocedure);
        ins text := pg_get_functiondef('assert_payout_insert_queued()'::regprocedure);
BEGIN
  IF position('IF OLD.status <> ''queued'' THEN' IN body) = 0
     OR position('PAYOUT_IMMUTABLE_FIELD (0260)' IN body) = 0
     OR position('kv_payout_destination_verified(OLD.bank_account_id)' IN body) = 0
     OR position('PAYOUT_BATCH_NOT_DUE (0257)' IN body) = 0
     OR position('PAYOUT_ILLEGAL_TRANSITION' IN body) > 0
     OR position('PAYOUT_INSERT_NOT_QUEUED (0260)' IN ins) = 0
     OR position('PAYOUT_BATCH_NOT_ATTACHABLE' IN ins) > 0 THEN
    RAISE EXCEPTION '0268: assert_payout_batch_approved() / assert_payout_insert_queued() are no longer 0260''s bodies — re-derive 268.1 by hand';
  END IF;
END $$;

CREATE OR REPLACE FUNCTION assert_payout_batch_approved() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  batch_status text;
  batch_execute_at timestamptz;
  rides boolean;
  attach_to text;
  attach_tenant uuid;
  release_from text;
  legal boolean;
BEGIN
  -- 0268 (HARDEN-2, R2-H1): EVERY status change is a move of the payout state machine —
  --   apps/api/src/modules/payments/domain/payout.state.ts, PAYOUT_TRANSITIONS (line 17):
  --     queued → processing | cancelled;  processing → success | failed;  failed → queued | reversed;  success → reversed;
  --     reversed, cancelled: terminal.
  -- One UPDATE may persist several of those steps at once (the entity takes them in memory and persists once: execute() writes
  -- processing → failed → reversed as processing → reversed, and from a never-claimed payout queued → processing → success), but never
  -- THROUGH queued: the only way into queued after INSERT is the machine's own edge failed → queued (W145 Retry), batch cleared below.
  -- apps/api/src/modules/payments/__tests__/harden2-0268.spec.ts derives this list from the exported table and compares.
  IF NEW.status IS DISTINCT FROM OLD.status THEN
    legal := CASE OLD.status::text
      WHEN 'queued'     THEN NEW.status::text IN ('processing', 'cancelled', 'success', 'failed', 'reversed')
      WHEN 'processing' THEN NEW.status::text IN ('success', 'failed', 'reversed')
      WHEN 'failed'     THEN NEW.status::text IN ('queued', 'reversed')
      WHEN 'success'    THEN NEW.status::text IN ('reversed')
      ELSE false END;
    IF NOT legal THEN
      RAISE EXCEPTION 'payout %: % -> % is not a move of the payout state machine (payout.state.ts); a payout never returns to the queue except failed -> queued — PAYOUT_ILLEGAL_TRANSITION (0268)',
        OLD.id, OLD.status, NEW.status
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;

  -- 0260 (HARDEN-1a, G1-F1): what a queued payout IS cannot change under it — and (0268) neither can a payout coming back into the
  -- queue: the retried payout is the same payout.
  IF (OLD.status = 'queued' OR NEW.status = 'queued')
     AND (NEW.bank_account_id IS DISTINCT FROM OLD.bank_account_id
          OR NEW.purpose_id IS DISTINCT FROM OLD.purpose_id
          OR NEW.amount_minor IS DISTINCT FROM OLD.amount_minor
          OR NEW.currency_code IS DISTINCT FROM OLD.currency_code
          OR NEW.user_id IS DISTINCT FROM OLD.user_id
          OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id) THEN
    RAISE EXCEPTION 'payout %: bank_account_id, purpose_id, amount_minor, currency_code, user_id and tenant_id cannot change while it is (or re-enters) queued — PAYOUT_IMMUTABLE_FIELD (0260)',
      OLD.id
      USING ERRCODE = 'check_violation';
  END IF;

  -- The retried payout re-enters the queue UNBATCHED (requeueFailed: batch_id → NULL). It rides whichever batch a maker prepares
  -- next, and a checker signs for it there — never the batch it failed in, never one a session names.
  IF OLD.status = 'failed' AND NEW.status = 'queued' AND NEW.batch_id IS NOT NULL THEN
    RAISE EXCEPTION 'payout %: failed -> queued must clear batch_id (it re-enters the queue unbatched; a checker signs for it in the next batch) — PAYOUT_ILLEGAL_TRANSITION (0268)',
      OLD.id
      USING ERRCODE = 'check_violation';
  END IF;

  IF NEW.batch_id IS DISTINCT FROM OLD.batch_id THEN
    -- Exactly the three shapes the surveys found (HARDEN-1a, HARDEN-2), in every status:
    --   ATTACH  NULL → a 'pending_approval' batch of the SAME tenant, staying queued  — PayoutBatchRepository.claimTenantQueuedIntoBatch;
    --   RELEASE a 'rejected' batch → NULL, staying queued                             — PayoutBatchRepository.releaseClaims;
    --   REQUEUE failed → queued, batch_id → NULL                                       — PayoutBatchRepository.requeueFailed.
    IF OLD.status = 'failed' AND NEW.status = 'queued' AND NEW.batch_id IS NULL THEN
      NULL;   -- REQUEUE
    ELSIF OLD.status = 'queued' AND NEW.status = 'queued' THEN
      IF OLD.batch_id IS NULL THEN
        SELECT b.status, b.tenant_id INTO attach_to, attach_tenant FROM public.payout_batches b WHERE b.id = NEW.batch_id;
      END IF;
      IF NEW.batch_id IS NULL THEN
        SELECT b.status INTO release_from FROM public.payout_batches b WHERE b.id = OLD.batch_id;
      END IF;
      -- COALESCE: an unknown batch (NULL status) is neither shape — a NULL here must refuse, never fall through.
      IF NOT (COALESCE(attach_to = 'pending_approval' AND attach_tenant = NEW.tenant_id, false) OR COALESCE(release_from = 'rejected', false)) THEN
        RAISE EXCEPTION 'payout %: batch_id may change only NULL -> a pending_approval batch of its own tenant, or a rejected batch -> NULL, while it stays queued (% -> %) — PAYOUT_IMMUTABLE_FIELD (0260, 0268)',
          OLD.id, OLD.batch_id, NEW.batch_id
          USING ERRCODE = 'check_violation';
      END IF;
    ELSE
      RAISE EXCEPTION 'payout %: batch_id may not change on a % -> % move (% -> %) — PAYOUT_IMMUTABLE_FIELD (0260, 0268)',
        OLD.id, OLD.status, NEW.status, OLD.batch_id, NEW.batch_id
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;

  IF OLD.status <> 'queued' OR NEW.status = 'queued' THEN
    RETURN NEW;
  END IF;

  -- From here: an exit from queued. Every column judged below is OLD's (equal to NEW's, by the refusals above).

  -- 0257 (FOLLOW-1a, D-1/D-2) + 0260 (G1-F4): money leaves only for a destination that passed the ₹1 check and the name rule and is
  -- still active — on EVERY exit from queued except 'cancelled' and 'failed' (neither sends money; cancelling returns it).
  IF NEW.status NOT IN ('cancelled', 'failed') AND NOT kv_payout_destination_verified(OLD.bank_account_id) THEN
    RAISE EXCEPTION 'payout %: destination % has not passed its ₹1 check and name rule, or is no longer active — PAYOUT_DESTINATION_NOT_VERIFIED (0257, kv_bank_account_verified)',
      OLD.id, OLD.bank_account_id
      USING ERRCODE = 'check_violation';
  END IF;
  -- 0268 (R2-M5): ... and it is the payee's own account. Not on 'cancelled' / 'failed': those send nothing, and cancelling is how a
  -- payout that names a stranger's account is taken off the queue.
  IF NEW.status NOT IN ('cancelled', 'failed') AND NOT kv_payout_destination_owned(OLD.bank_account_id, OLD.user_id, OLD.tenant_id) THEN
    RAISE EXCEPTION 'payout %: destination % is not the payee''s own account — PAYOUT_DESTINATION_NOT_PAYEES (0268)',
      OLD.id, OLD.bank_account_id
      USING ERRCODE = 'check_violation';
  END IF;

  IF OLD.batch_id IS NULL THEN
    -- 0174: a purpose declaring rides_batch may not leave queued without a batch (and so without two signatures).
    SELECT COALESCE((lv.meta->>'rides_batch')::boolean, false) INTO rides FROM public.lookup_values lv WHERE lv.id = OLD.purpose_id;
    IF COALESCE(rides, false) AND NEW.status NOT IN ('cancelled') THEN
      RAISE EXCEPTION 'payout % has a purpose that rides the batch; it may not leave queued without an approved batch (two-person rule, 0174)', OLD.id
        USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;

  SELECT status, execute_at INTO batch_status, batch_execute_at FROM public.payout_batches WHERE id = OLD.batch_id;
  IF batch_status IS NULL THEN
    RAISE EXCEPTION 'payout % names batch % which does not exist; a batched payout cannot execute without an approved batch',
      OLD.id, OLD.batch_id
      USING ERRCODE = 'check_violation';
  END IF;
  IF batch_status NOT IN ('approved','executing') THEN
    RAISE EXCEPTION 'payout % belongs to batch % in status %; money may only leave an approved batch (two-person rule)',
      OLD.id, OLD.batch_id, batch_status
      USING ERRCODE = 'check_violation';
  END IF;
  -- 0257 (FOLLOW-1a, D-4) + 0260: an approved batch pays at its execute_at and not before (DB clock) — on every exit from queued except
  -- 'cancelled' and 'failed'. NULL execute_at = as soon as approved (executionVerdict, domain/payout-approval.ts).
  IF NEW.status NOT IN ('cancelled', 'failed') AND batch_execute_at IS NOT NULL AND batch_execute_at > now() THEN
    RAISE EXCEPTION 'payout % belongs to batch % which is not due until % — PAYOUT_BATCH_NOT_DUE (0257)',
      OLD.id, OLD.batch_id, batch_execute_at
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
-- trg_payout_batch_approved (0260: BEFORE UPDATE, every column) binds to the function by name; re-creating the function is enough.

CREATE OR REPLACE FUNCTION assert_payout_insert_queued() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE b_status text; b_tenant uuid;
BEGIN
  IF NEW.status IS DISTINCT FROM 'queued' THEN
    RAISE EXCEPTION 'payout %: a payout may only be inserted as queued (got %) — PAYOUT_INSERT_NOT_QUEUED (0260)', NEW.id, NEW.status
      USING ERRCODE = 'check_violation';
  END IF;
  -- 0268 (R2-H2): a payout is born unbatched, or inside a batch nobody has signed yet — 'open' (the loan-disbursement and co-op runs
  -- insert their payouts into the run's own open batch, LoanDisbursementRepository / CoopPayoutRepository.insertPayout) or
  -- 'pending_approval' — of its OWN tenant. Never into a batch a checker already approved: they would sign for a list that grew after.
  IF NEW.batch_id IS NOT NULL THEN
    SELECT b.status, b.tenant_id INTO b_status, b_tenant FROM public.payout_batches b WHERE b.id = NEW.batch_id;
    IF b_status IS NULL OR b_status NOT IN ('open', 'pending_approval') OR b_tenant IS DISTINCT FROM NEW.tenant_id THEN
      RAISE EXCEPTION 'payout %: it may be born only into an open or pending_approval batch of its own tenant (batch %, %) — PAYOUT_BATCH_NOT_ATTACHABLE (0268)',
        NEW.id, NEW.batch_id, coalesce(b_status, 'not visible')
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  -- 0268 (R2-M5): the destination is the payee's own.
  IF NOT kv_payout_destination_owned(NEW.bank_account_id, NEW.user_id, NEW.tenant_id) THEN
    RAISE EXCEPTION 'payout %: destination % is not the payee''s own account — PAYOUT_DESTINATION_NOT_PAYEES (0268)', NEW.id, NEW.bank_account_id
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

-- ------------------------------------------------------------------------------------------------------------------
-- 268.2  payout_batches — THE TWO-PERSON RULE, EVERYWHERE (R2-H2, G1-F9, R-4)
-- ------------------------------------------------------------------------------------------------------------------
-- R-4 (lead, 2026-12-06, under the founder's delegation): money out ALWAYS needs two people, whatever the threshold. The CHECK no longer
-- reads checker_threshold_minor or items_total_minor, so nothing in the same UPDATE can switch it off. It binds every DECISION
-- (approve and reject alike): the maker withdraws nothing by deciding it — a second person rejects.
ALTER TABLE payout_batches DROP CONSTRAINT IF EXISTS ck_payout_batch_maker_ne_checker;
ALTER TABLE payout_batches ADD CONSTRAINT ck_payout_batch_maker_ne_checker
  CHECK (decided_by IS NULL OR (prepared_by IS NOT NULL AND decided_by <> prepared_by)) NOT VALID;
DO $$
DECLARE n int;
BEGIN
  SELECT count(*) INTO n FROM payout_batches WHERE NOT (decided_by IS NULL OR (prepared_by IS NOT NULL AND decided_by <> prepared_by));
  IF n = 0 THEN
    EXECUTE 'ALTER TABLE payout_batches VALIDATE CONSTRAINT ck_payout_batch_maker_ne_checker';
  ELSE
    RAISE NOTICE '0268: % payout_batches row(s) were decided by their own maker; ck_payout_batch_maker_ne_checker stays NOT VALID (it binds every new write)', n;
  END IF;
END $$;
-- checker_threshold_minor is KEPT: PayoutApprovalService.prepare still pins the tenant's setting on the row and the W146 console prints
-- it. It no longer decides anything (the domain's approvalRefusal and this CHECK ignore it).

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

  -- The state machine: apps/api/src/modules/payments/domain/payout-batch.state.ts, PAYOUT_BATCH_TRANSITIONS (line 22):
  --   open → executing | failed;  pending_approval → approved | rejected | expired;  approved → executing | failed;
  --   executing → executed | failed;  rejected, expired, executed, failed: terminal.
  -- PLUS the three edges real code writes that the file does not list (each named; harden2-0268.spec.ts pins the list):
  --   approved → executed  PayoutBatch.close() (payout-batch.entity.ts) moves approved → executing → executed in memory and the batch
  --                        close persists ONCE (PayoutBatchRepository.update, kv_relay);
  --   open → approved      the admin realm's approval of a run batch (apps/admin-api payout-ops approveBatch; its domain
  --   open → returned      apps/admin-api/src/modules/payout-ops/domain/batch-approval.ts) — and the return, with its reason.
  -- approved → pending_approval is not a move: a signed batch can never be re-opened to add payouts.
  IF NEW.status IS DISTINCT FROM OLD.status THEN
    legal := CASE OLD.status
      WHEN 'open'             THEN NEW.status IN ('executing', 'failed', 'approved', 'returned')
      WHEN 'pending_approval' THEN NEW.status IN ('approved', 'rejected', 'expired')
      WHEN 'approved'         THEN NEW.status IN ('executing', 'failed', 'executed')
      WHEN 'executing'        THEN NEW.status IN ('executed', 'failed')
      ELSE false END;
    IF NOT legal THEN
      RAISE EXCEPTION 'payout batch %: % -> % is not a move of the batch state machine (payout-batch.state.ts) — PAYOUT_BATCH_ILLEGAL_TRANSITION (0268)',
        OLD.id, OLD.status, NEW.status
        USING ERRCODE = 'check_violation';
    END IF;
    -- An open run batch is approved by the admin realm's approver, never by a tenant column.
    IF OLD.status = 'open' AND NEW.status = 'approved' AND (NEW.approved_by_admin_id IS NULL OR NEW.decided_by IS NOT NULL) THEN
      RAISE EXCEPTION 'payout batch %: an open batch is approved only by the admin realm (approved_by_admin_id) — PAYOUT_BATCH_ILLEGAL_TRANSITION (0268)', OLD.id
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
  --   decided_by / decided_at / decision_note — pending_approval → approved | rejected (the tenant plane, recordDecision);
  --   approved_by_admin_id / approved_at      — open → approved (the admin realm, approveBatch);
  --   returned_by_admin_id / returned_at / return_reason — open → returned (returnBatch).
  IF (NEW.decided_by IS DISTINCT FROM OLD.decided_by OR NEW.decided_at IS DISTINCT FROM OLD.decided_at
      OR NEW.decision_note IS DISTINCT FROM OLD.decision_note)
     AND NOT (OLD.status = 'pending_approval' AND NEW.status IN ('approved', 'rejected')
              AND OLD.decided_by IS NULL AND OLD.decided_at IS NULL AND OLD.decision_note IS NULL) THEN
    RAISE EXCEPTION 'payout batch %: decided_by, decided_at and decision_note are written once, by the decision (pending_approval -> approved | rejected) — PAYOUT_BATCH_FROZEN_FIELD (0268)', OLD.id
      USING ERRCODE = 'check_violation';
  END IF;
  IF (NEW.approved_by_admin_id IS DISTINCT FROM OLD.approved_by_admin_id OR NEW.approved_at IS DISTINCT FROM OLD.approved_at)
     AND NOT (OLD.status = 'open' AND NEW.status = 'approved' AND OLD.approved_by_admin_id IS NULL AND OLD.approved_at IS NULL) THEN
    RAISE EXCEPTION 'payout batch %: approved_by_admin_id and approved_at are written once, by the admin approval (open -> approved) — PAYOUT_BATCH_FROZEN_FIELD (0268)', OLD.id
      USING ERRCODE = 'check_violation';
  END IF;
  IF (NEW.returned_by_admin_id IS DISTINCT FROM OLD.returned_by_admin_id OR NEW.returned_at IS DISTINCT FROM OLD.returned_at
      OR NEW.return_reason IS DISTINCT FROM OLD.return_reason)
     AND NOT (OLD.status = 'open' AND NEW.status = 'returned'
              AND OLD.returned_by_admin_id IS NULL AND OLD.returned_at IS NULL AND OLD.return_reason IS NULL) THEN
    RAISE EXCEPTION 'payout batch %: returned_by_admin_id, returned_at and return_reason are written once, by the return (open -> returned) — PAYOUT_BATCH_FROZEN_FIELD (0268)', OLD.id
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS trg_payout_batch_moves ON payout_batches;
CREATE TRIGGER trg_payout_batch_moves
  BEFORE INSERT OR UPDATE ON payout_batches
  FOR EACH ROW
  EXECUTE FUNCTION assert_payout_batch_moves();

-- Grants: column-level, exactly what each writer's code sets (the survey above). SELECT is unchanged for every reader.
REVOKE INSERT, UPDATE ON payout_batches FROM kv_app, kv_relay, kv_admin;
-- kv_app: PayoutBatchRepository.insertPending; LoanDisbursementRepository / CoopPayoutRepository.insertBatch.
GRANT INSERT (id, tenant_id, batch_type, total_minor, count, status, prepared_by, prepared_at, cut_off_at, execute_at,
              checker_threshold_minor, items_total_minor) ON payout_batches TO kv_app;
-- kv_app: setItemsTotal; recordDecision.
GRANT UPDATE (items_total_minor, count, status, decided_by, decided_at, decision_note, preflight, updated_at) ON payout_batches TO kv_app;
-- kv_relay: the batch close (PayoutBatchRepository.update). No INSERT: runBatch is deleted (FOLLOW-1a).
GRANT UPDATE (total_minor, count, status, executed_at, updated_at) ON payout_batches TO kv_relay;
-- kv_admin: payout-ops approveBatch / returnBatch / recordPreflight. No INSERT: admin-api never creates a batch.
GRANT UPDATE (status, approved_by_admin_id, approved_at, returned_by_admin_id, returned_at, return_reason, preflight, preflight_at,
              updated_at) ON payout_batches TO kv_admin;

-- ------------------------------------------------------------------------------------------------------------------
-- 268.3  every plpgsql trigger function searches pg_temp LAST (R2-M3) — ALTER, not re-create: bodies untouched
-- ------------------------------------------------------------------------------------------------------------------
-- 0261.6 swept SECURITY DEFINERs only. An INVOKER trigger function that reads an unqualified table (trg_bank_accounts_penny_rule reads
-- bank_account_validations, 0255; assert_instructor_agreement_parties reads instructors, 0174) could be shadowed by a session's TEMP
-- table. Generated from the catalogue: every plpgsql function in public returning trigger, not owned by an extension.
DO $$
DECLARE f record;
BEGIN
  FOR f IN SELECT p.oid::regprocedure AS sig FROM pg_proc p JOIN pg_language l ON l.oid = p.prolang
            WHERE p.pronamespace = 'public'::regnamespace AND p.prorettype = 'trigger'::regtype AND l.lanname = 'plpgsql'
              AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_proc'::regclass AND d.objid = p.oid AND d.deptype = 'e')
              AND NOT (coalesce(p.proconfig, '{}') @> ARRAY['search_path=public, pg_temp'])
            ORDER BY 1
  LOOP
    EXECUTE format('ALTER FUNCTION %s SET search_path = public, pg_temp', f.sig);
  END LOOP;
END $$;

-- ------------------------------------------------------------------------------------------------------------------
-- 268.4  a ₹1 check, once recorded on the account, is never forgotten (R2-M4)
-- ------------------------------------------------------------------------------------------------------------------
-- 0260's freeze reads penny_validation_id (the account's own memory of its check — the only one another tenant's session can see).
-- BankValidationRepository.writeAccountResult always WRITES an id (a re-check replaces it, never clears it); nothing in code clears it.
-- ALLOWED, by name: the DPDP erasure (deleted_at set in the SAME UPDATE — 0260's shape).
CREATE OR REPLACE FUNCTION assert_bank_account_penny_id_kept() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF OLD.penny_validation_id IS NOT NULL AND NEW.penny_validation_id IS NULL AND NEW.deleted_at IS NULL THEN
    RAISE EXCEPTION 'bank account %: penny_validation_id, once set, is never cleared (only the DPDP erasure, which sets deleted_at in the same UPDATE, may) — BANK_ACCOUNT_CHECK_NOT_CLEARABLE (0268)',
      OLD.id
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS trg_bank_accounts_penny_id_kept ON bank_accounts;
CREATE TRIGGER trg_bank_accounts_penny_id_kept
  BEFORE UPDATE OF penny_validation_id ON bank_accounts
  FOR EACH ROW
  EXECUTE FUNCTION assert_bank_account_penny_id_kept();

-- ------------------------------------------------------------------------------------------------------------------
-- 268.6  data_subject_requests — completed only by the executor; a tenant never rejects a member's request (R2-M6)
-- ------------------------------------------------------------------------------------------------------------------
DO $$
DECLARE body text := pg_get_functiondef('assert_dsr_moves()'::regprocedure);
BEGIN
  IF position('DSR_ILLEGAL_TRANSITION (0261)' IN body) = 0 OR position('DSR_COOLING_MOVED_EARLIER (0261)' IN body) = 0
     OR position('DSR_TERMINAL (0261)' IN body) = 0 OR position('DSR_ROLE_MAY_NOT_MOVE' IN body) > 0 THEN
    RAISE EXCEPTION '0268: assert_dsr_moves() is no longer 0261''s body — re-derive 268.6 by hand';
  END IF;
END $$;

CREATE OR REPLACE FUNCTION assert_dsr_moves() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE allowed boolean; executor boolean; mine boolean;
BEGIN
  -- Who and what the request is about never changes (the executor erases the person the row names).
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.user_id IS DISTINCT FROM OLD.user_id
     OR NEW.request_type IS DISTINCT FROM OLD.request_type OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'data subject request %: id, user_id, request_type and created_at are immutable — DSR_IMMUTABLE_FIELD (0261)', OLD.id
      USING ERRCODE = 'check_violation';
  END IF;
  -- The cooling-off is set once and never shortened (nor cleared).
  IF OLD.cooling_ends_at IS NOT NULL
     AND (NEW.cooling_ends_at IS NULL OR NEW.cooling_ends_at < OLD.cooling_ends_at) THEN
    RAISE EXCEPTION 'data subject request %: cooling_ends_at may not move earlier or be cleared (% -> %) — DSR_COOLING_MOVED_EARLIER (0261)',
      OLD.id, OLD.cooling_ends_at, NEW.cooling_ends_at
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status THEN
    -- Mirrors apps/api/src/modules/identity/domain/data-subject-request.entity.ts NEXT exactly — which is
    -- apps/admin-api/src/modules/compliance-ops/domain/dsr.state.ts TRANSITIONS (the operator's moves) plus the executor's moves its
    -- header names (in_progress ⇄ blocked → completed, 0245). completed and rejected are terminal.
    allowed := CASE OLD.status
      WHEN 'open' THEN NEW.status IN ('in_progress', 'rejected')
      WHEN 'in_progress' THEN NEW.status IN ('completed', 'rejected', 'blocked')
      WHEN 'blocked' THEN NEW.status IN ('in_progress', 'completed', 'rejected')
      ELSE false END;
    IF NOT allowed THEN
      RAISE EXCEPTION 'data subject request %: % -> % is not a move of the DSR state machine — DSR_ILLEGAL_TRANSITION (0261)',
        OLD.id, OLD.status, NEW.status
        USING ERRCODE = 'check_violation';
    END IF;
    -- 0268 (HARDEN-2, R2-M6): WHO may make the move. The executor is the table owner: 0245/0256's kv_dsr_erasure_execute and its
    -- siblings are SECURITY DEFINERs owned by it (a superuser session is the owner's equal).
    executor := pg_has_role(current_user, (SELECT c.relowner FROM pg_class c WHERE c.oid = 'public.data_subject_requests'::regclass), 'MEMBER');
    IF NOT executor THEN
      -- An erasure is completed only by the executor, which erased the person first (DPDP evidence, G1-F7's class).
      IF NEW.status = 'completed' AND OLD.request_type = 'erasure' THEN
        RAISE EXCEPTION 'data subject request %: an erasure is completed only by the erasure executor (kv_dsr_erasure_execute), never by % directly — DSR_ERASURE_COMPLETED_BY_EXECUTOR (0268)',
          OLD.id, current_user
          USING ERRCODE = 'check_violation';
      END IF;
      -- In and out of blocked is the executor's alone (dsr.state.ts header).
      IF NEW.status = 'blocked' OR (OLD.status = 'blocked' AND NEW.status <> 'rejected') THEN
        RAISE EXCEPTION 'data subject request %: % -> % is the erasure executor''s move, not %''s — DSR_ROLE_MAY_NOT_MOVE (0268)',
          OLD.id, OLD.status, NEW.status, current_user
          USING ERRCODE = 'check_violation';
      END IF;
      -- The worker only starts a request whose cooling-off ended (dpdp-erasure-cooling job): open → in_progress, nothing else.
      IF current_user = 'kv_relay' AND NOT (OLD.status = 'open' AND NEW.status = 'in_progress') THEN
        RAISE EXCEPTION 'data subject request %: the worker only starts a request (open -> in_progress), never % -> % — DSR_ROLE_MAY_NOT_MOVE (0268)',
          OLD.id, OLD.status, NEW.status
          USING ERRCODE = 'check_violation';
      END IF;
      -- The request tier moves only its OWN session person's request (PrivacyService runs with app.user_id = the person): start it,
      -- complete a portability export once its file exists, withdraw it. A tenant session never decides a member's request — only the
      -- member (withdraw) or the platform (kv_admin) rejects.
      IF current_user = 'kv_app' THEN
        mine := kv_session_user() IS NOT DISTINCT FROM OLD.user_id AND kv_session_user() IS NOT NULL;
        IF NOT mine THEN
          RAISE EXCEPTION 'data subject request %: only the person it belongs to (or the platform) may move it, never a tenant session — DSR_ROLE_MAY_NOT_MOVE (0268)', OLD.id
            USING ERRCODE = 'check_violation';
        END IF;
        IF NEW.status = 'completed' AND OLD.request_type <> 'portability' THEN
          RAISE EXCEPTION 'data subject request %: the request tier completes only a portability export, not % — DSR_ROLE_MAY_NOT_MOVE (0268)', OLD.id, OLD.request_type
            USING ERRCODE = 'check_violation';
        END IF;
      END IF;
    END IF;
  END IF;
  -- An erased (completed) request's record of what was erased is final.
  IF OLD.status = 'completed'
     AND (NEW.completed_at IS DISTINCT FROM OLD.completed_at OR NEW.erasure_summary IS DISTINCT FROM OLD.erasure_summary) THEN
    RAISE EXCEPTION 'data subject request %: it is completed; completed_at and erasure_summary are final — DSR_TERMINAL (0261)', OLD.id
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
-- trg_dsr_moves (0261) binds to the function by name.

-- ------------------------------------------------------------------------------------------------------------------
-- 268.7  user_tenant_roles — a seat is never re-pointed (R2-M7)
-- ------------------------------------------------------------------------------------------------------------------
DO $$
DECLARE b1 text := pg_get_functiondef('user_tenant_roles_no_support_desk()'::regprocedure);
BEGIN
  IF position('[SUPPORT_DESK_IS_PLATFORM] the support desk (support_agent' IN b1) = 0
     OR position('session_user = ''kv_admin''' IN b1) = 0
     OR position('USER_TENANT_ROLE_SEAT_FROZEN' IN b1) > 0 THEN
    RAISE EXCEPTION '0268: user_tenant_roles_no_support_desk() is no longer 0262''s body — re-derive 268.7 by hand';
  END IF;
END $$;

CREATE OR REPLACE FUNCTION user_tenant_roles_no_support_desk() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  realm boolean := session_user = 'kv_admin' OR EXISTS (SELECT 1 FROM pg_roles WHERE rolname = session_user AND rolsuper);
BEGIN
  -- 0268 (HARDEN-2, R2-M7): a seat is the person and the organisation it was given to. Re-pointing it would hand its keys (a desk
  -- seat's dispute.resolve and order.refund among them) to someone nobody seated. Frozen for EVERY realm: no code writes either
  -- column after INSERT (grep), and the DPDP erasure deactivates seats, it never re-points them.
  IF TG_OP = 'UPDATE' AND (NEW.user_id IS DISTINCT FROM OLD.user_id OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id) THEN
    RAISE EXCEPTION '[USER_TENANT_ROLE_SEAT_FROZEN] a seat''s user_id and tenant_id never change after it is created — seat a new row instead — PC-56 HARDEN-2 (0268)'
      USING ERRCODE = 'check_violation';
  END IF;
  IF realm THEN RETURN NEW; END IF;
  IF NOT NEW.is_active THEN RETURN NEW; END IF;
  IF NOT EXISTS (SELECT 1 FROM roles r WHERE r.id = NEW.role_id AND r.code = 'support_agent') THEN RETURN NEW; END IF;
  IF TG_OP = 'INSERT'
     OR NOT OLD.is_active
     OR NEW.role_id IS DISTINCT FROM OLD.role_id
     OR NEW.approved_at IS DISTINCT FROM OLD.approved_at
     OR (OLD.deleted_at IS NOT NULL AND NEW.deleted_at IS NULL) THEN
    RAISE EXCEPTION '[SUPPORT_DESK_IS_PLATFORM] the support desk (support_agent: dispute.resolve, order.refund, review.moderate) is the platform''s — it is seated only from the admin realm, never inside an organisation — PC-56 FOLLOW-2a (0262)'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_utr_no_support_desk_role ON user_tenant_roles;
CREATE TRIGGER trg_utr_no_support_desk_role
  BEFORE INSERT OR UPDATE OF role_id, is_active, approved_at, deleted_at, user_id, tenant_id ON user_tenant_roles
  FOR EACH ROW EXECUTE FUNCTION user_tenant_roles_no_support_desk();
COMMENT ON TRIGGER trg_utr_no_support_desk_role ON user_tenant_roles IS
  'PC-56 FOLLOW-2a (0262) + HARDEN-2 (0268, R2-M7): the tenant role support_agent is seated only from the admin realm; and a seat''s user_id / tenant_id are frozen for every realm (USER_TENANT_ROLE_SEAT_FROZEN).';

-- ------------------------------------------------------------------------------------------------------------------
-- 268.8  kv_relay on subscriptions: the plan-change job's columns only (R2-L3)
-- ------------------------------------------------------------------------------------------------------------------
-- The kv_relay registry (apps/api/test/kv-relay) lists every statement kv_relay runs. On subscriptions it UPDATEs in ONE place:
-- apps/worker/src/jobs/pending-plan-change.job.ts (plan_id, price_minor, the four pending_* columns, updated_at) — dark behind
-- plan_downgrade_apply (OFF). Every other kv_relay statement on the table is a SELECT. No kv_relay INSERT exists.
-- price_minor STAYS writable by kv_relay: that job is its real writer (it applies the scheduled downgrade's price).
REVOKE INSERT, UPDATE ON subscriptions FROM kv_relay;
GRANT UPDATE (plan_id, price_minor, pending_plan_id, pending_price_minor, pending_effective_date, pending_reason, updated_at)
  ON subscriptions TO kv_relay;

-- ------------------------------------------------------------------------------------------------------------------
-- 268.9a sms_spend_daily: only the budget path writes it, and only the way it writes (0252)
-- ------------------------------------------------------------------------------------------------------------------
-- The budget path IS kv_app: SmsBudgetService.reserve / release run through the UnitOfWork (core/notify/sms-budget.ts). So the
-- grant stays with kv_app, narrowed to the columns it writes, and a trigger holds the row's shape:
--   • the key (day, scope) never changes; a row is born with every counter 0 and no alert stamp;
--   • refused only grows; each alert stamp is set ONCE (NULL → a time) and never cleared or moved;
--   • estimated_paise / segments / sends / exempt_sends only grow — EXCEPT the release shape (a send that did not happen gives its
--     estimate back, SmsBudgetService.release): one send per statement, no counter growing in it, refused and the stamps untouched,
--     and no more paise than its segments cost at the platform price;
--   • DELETE is refused for every role (no privilege for any app role; a statement trigger for the owner too).
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON sms_spend_daily FROM kv_app;
GRANT INSERT (day, scope) ON sms_spend_daily TO kv_app;
GRANT UPDATE (estimated_paise, segments, sends, exempt_sends, refused, alert_threshold_at, alert_cap_at, updated_at) ON sms_spend_daily TO kv_app;

CREATE OR REPLACE FUNCTION assert_sms_spend_daily_rules() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE price bigint; d_sends bigint; d_exempt bigint; d_segments bigint; d_paise bigint; v jsonb;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.estimated_paise <> 0 OR NEW.segments <> 0 OR NEW.sends <> 0 OR NEW.exempt_sends <> 0 OR NEW.refused <> 0
       OR NEW.alert_threshold_at IS NOT NULL OR NEW.alert_cap_at IS NOT NULL THEN
      RAISE EXCEPTION 'sms_spend_daily %/%: a budget day is born with every counter 0 and no alert stamp — SMS_SPEND_SHAPE (0268)', NEW.day, NEW.scope
        USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.day IS DISTINCT FROM OLD.day OR NEW.scope IS DISTINCT FROM OLD.scope THEN
    RAISE EXCEPTION 'sms_spend_daily %/%: the budget day and scope never change — SMS_SPEND_SHAPE (0268)', OLD.day, OLD.scope
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.refused < OLD.refused
     OR (OLD.alert_threshold_at IS NOT NULL AND NEW.alert_threshold_at IS DISTINCT FROM OLD.alert_threshold_at)
     OR (OLD.alert_cap_at IS NOT NULL AND NEW.alert_cap_at IS DISTINCT FROM OLD.alert_cap_at) THEN
    RAISE EXCEPTION 'sms_spend_daily %/%: refused only grows and each alert stamp is set once — SMS_SPEND_SHAPE (0268)', OLD.day, OLD.scope
      USING ERRCODE = 'check_violation';
  END IF;
  d_sends := OLD.sends - NEW.sends; d_exempt := OLD.exempt_sends - NEW.exempt_sends;
  d_segments := OLD.segments - NEW.segments; d_paise := OLD.estimated_paise - NEW.estimated_paise;
  IF d_sends <= 0 AND d_exempt <= 0 AND d_segments <= 0 AND d_paise <= 0 THEN
    RETURN NEW;   -- nothing went down: a reservation, a refusal, an alert stamp
  END IF;
  -- Something went down: it must be exactly ONE release (SmsBudgetService.release).
  v := kv_platform_setting('notify.sms_price_paise_per_segment');
  price := CASE WHEN jsonb_typeof(v) = 'number' AND (v #>> '{}')::numeric >= 0 THEN floor((v #>> '{}')::numeric)::bigint
                WHEN jsonb_typeof(v) = 'string' AND (v #>> '{}') ~ '^[0-9]+$' THEN (v #>> '{}')::bigint ELSE 0 END;
  IF NOT (d_sends = 1 AND d_exempt IN (0, 1) AND d_segments >= 0 AND d_paise >= 0
          AND d_paise <= d_segments * price
          AND NEW.refused = OLD.refused
          AND NEW.alert_threshold_at IS NOT DISTINCT FROM OLD.alert_threshold_at
          AND NEW.alert_cap_at IS NOT DISTINCT FROM OLD.alert_cap_at) THEN
    RAISE EXCEPTION 'sms_spend_daily %/%: counters only grow, except one release per statement (one send, its own segments, at most their price) — SMS_SPEND_SHAPE (0268)', OLD.day, OLD.scope
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS trg_sms_spend_daily_rules ON sms_spend_daily;
CREATE TRIGGER trg_sms_spend_daily_rules
  BEFORE INSERT OR UPDATE ON sms_spend_daily
  FOR EACH ROW
  EXECUTE FUNCTION assert_sms_spend_daily_rules();

CREATE OR REPLACE FUNCTION refuse_sms_spend_daily_delete() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  RAISE EXCEPTION 'sms_spend_daily is the SMS budget''s record: rows are never deleted or truncated (0268) — SMS_SPEND_SHAPE'
    USING ERRCODE = 'insufficient_privilege';
END;
$$;
DROP TRIGGER IF EXISTS trg_sms_spend_daily_no_delete ON sms_spend_daily;
CREATE TRIGGER trg_sms_spend_daily_no_delete
  BEFORE DELETE OR TRUNCATE ON sms_spend_daily
  FOR EACH STATEMENT
  EXECUTE FUNCTION refuse_sms_spend_daily_delete();

-- ------------------------------------------------------------------------------------------------------------------
-- 268.9b the money-notice words of 0252 get their approver's name (0252 left approved_by empty)
-- ------------------------------------------------------------------------------------------------------------------
-- 0252 inserted version 1 of each money-notice SMS / email template 'approved' with NO approver (approved_by_admin_id NULL; the
-- approver is not an admin-realm row). A version's words are immutable (0122), so the approval is recorded as a NEW version 2 with
-- the SAME words, hash and provider ref, whose reason names it; version 1 is superseded and the serving pointer moves to version 2.
-- Nothing a user receives changes.
INSERT INTO notification_template_versions (
  template_id, tenant_id, event_code, channel, language_code, version_no, subject, body,
  provider_template_ref, body_sha256, lifecycle, needs_second_person, approved_at, reason)
SELECT v.template_id, v.tenant_id, v.event_code, v.channel, v.language_code, 2, v.subject, v.body,
       v.provider_template_ref, v.body_sha256, 'approved', v.needs_second_person, now(),
       'PC-56 HARDEN-2 (0268): the words of version 1 (PC-56 NOTIFY-1b, 0252), unchanged — approved by the lead under the founder''s delegation, 2026-12-06. 0252 recorded no approver.'
  FROM notification_template_versions v
  JOIN notification_templates t ON t.id = v.template_id AND t.serving_version_id = v.id
 WHERE v.tenant_id IS NULL AND v.version_no = 1 AND v.lifecycle = 'approved'
   AND v.approved_by_admin_id IS NULL AND v.approved_by_user_id IS NULL
   AND v.reason LIKE 'PC-56 NOTIFY-1b (0252):%'
ON CONFLICT (template_id, version_no) DO NOTHING;

UPDATE notification_templates t
   SET serving_version_id = v2.id
  FROM notification_template_versions v1, notification_template_versions v2
 WHERE v1.id = t.serving_version_id AND v1.version_no = 1 AND v1.reason LIKE 'PC-56 NOTIFY-1b (0252):%'
   AND v2.template_id = t.id AND v2.version_no = 2 AND v2.reason LIKE 'PC-56 HARDEN-2 (0268):%'
   AND v2.body_sha256 = v1.body_sha256;

UPDATE notification_template_versions v1
   SET lifecycle = 'superseded'
 WHERE v1.version_no = 1 AND v1.tenant_id IS NULL AND v1.lifecycle = 'approved' AND v1.reason LIKE 'PC-56 NOTIFY-1b (0252):%'
   AND EXISTS (SELECT 1 FROM notification_templates t JOIN notification_template_versions v2 ON v2.id = t.serving_version_id
                WHERE t.id = v1.template_id AND v2.version_no = 2 AND v2.reason LIKE 'PC-56 HARDEN-2 (0268):%');

-- ------------------------------------------------------------------------------------------------------------------
-- 268.10 ck_payout_batch_approval_evidence: VALIDATED once nothing violates it (0174, R2-L1)
-- ------------------------------------------------------------------------------------------------------------------
DO $$
DECLARE n int;
BEGIN
  SELECT count(*) INTO n FROM payout_batches
   WHERE NOT ((status IN ('approved', 'executing', 'executed')
               AND ((approved_by_admin_id IS NOT NULL AND approved_at IS NOT NULL) OR (decided_by IS NOT NULL AND decided_at IS NOT NULL)))
              OR status IN ('open', 'pending_approval', 'rejected', 'expired', 'returned', 'failed'));
  IF n = 0 THEN
    EXECUTE 'ALTER TABLE payout_batches VALIDATE CONSTRAINT ck_payout_batch_approval_evidence';
  ELSE
    RAISE NOTICE '0268: % payout_batches row(s) violate ck_payout_batch_approval_evidence; it stays NOT VALID (it binds every new write)', n;
  END IF;
END $$;

-- ------------------------------------------------------------------------------------------------------------------
-- Self-assertions: read back from the catalogue.
-- ------------------------------------------------------------------------------------------------------------------
DO $$
DECLARE
  got text; want text; bad text; r text;
  pb text := pg_get_functiondef('assert_payout_batch_approved()'::regprocedure);
  pi text := pg_get_functiondef('assert_payout_insert_queued()'::regprocedure);
  cols text;
BEGIN
  -- 268.1
  IF position('PAYOUT_ILLEGAL_TRANSITION (0268)' IN pb) = 0 OR position('kv_payout_destination_owned(OLD.bank_account_id' IN pb) = 0
     OR position('PAYOUT_BATCH_NOT_ATTACHABLE (0268)' IN pi) = 0 OR position('PAYOUT_DESTINATION_NOT_PAYEES (0268)' IN pi) = 0 THEN
    RAISE EXCEPTION '0268: the payout gate did not land';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_proc WHERE oid = 'kv_payout_destination_owned(uuid,uuid,uuid)'::regprocedure
              AND (NOT prosecdef OR NOT (proconfig @> ARRAY['search_path=public, pg_temp'])))
     OR has_function_privilege('public', 'kv_payout_destination_owned(uuid,uuid,uuid)', 'EXECUTE')
     OR NOT has_function_privilege('kv_relay', 'kv_payout_destination_owned(uuid,uuid,uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION '0268: kv_payout_destination_owned is not a pinned definer executable by kv_app / kv_relay only';
  END IF;

  -- 268.2
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'payout_batches'::regclass AND conname = 'ck_payout_batch_maker_ne_checker'
                    AND pg_get_constraintdef(oid) NOT LIKE '%checker_threshold_minor%' AND pg_get_constraintdef(oid) NOT LIKE '%items_total_minor%') THEN
    RAISE EXCEPTION '0268: ck_payout_batch_maker_ne_checker is not the unconditional CHECK';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_trigger t WHERE t.tgrelid = 'payout_batches'::regclass AND t.tgname = 'trg_payout_batch_moves'
                    AND (t.tgtype & 2) <> 0 AND (t.tgtype & 4) <> 0 AND (t.tgtype & 16) <> 0 AND cardinality(t.tgattr::int2[]) = 0) THEN
    RAISE EXCEPTION '0268: trg_payout_batch_moves is not BEFORE INSERT OR UPDATE (every column) on payout_batches';
  END IF;
  FOREACH r IN ARRAY ARRAY['kv_app', 'kv_relay', 'kv_admin', 'kv_wallet', 'kv_readonly'] LOOP
    IF has_table_privilege(r, 'payout_batches', 'INSERT') OR has_table_privilege(r, 'payout_batches', 'UPDATE')
       OR has_table_privilege(r, 'payout_batches', 'DELETE') OR has_table_privilege(r, 'payout_batches', 'TRUNCATE') THEN
      RAISE EXCEPTION '0268: % still holds a table-wide write on payout_batches', r;
    END IF;
    FOR cols IN SELECT unnest(ARRAY['INSERT', 'UPDATE']) LOOP
      SELECT coalesce(string_agg(a.attname, ',' ORDER BY a.attname), '') INTO got
        FROM pg_attribute a WHERE a.attrelid = 'payout_batches'::regclass AND a.attnum > 0 AND NOT a.attisdropped
         AND has_column_privilege(r, 'payout_batches', a.attname, cols);
      want := CASE r || '/' || cols
        WHEN 'kv_app/INSERT' THEN 'batch_type,checker_threshold_minor,count,cut_off_at,execute_at,id,items_total_minor,prepared_at,prepared_by,status,tenant_id,total_minor'
        WHEN 'kv_app/UPDATE' THEN 'count,decided_at,decided_by,decision_note,items_total_minor,preflight,status,updated_at'
        WHEN 'kv_relay/UPDATE' THEN 'count,executed_at,status,total_minor,updated_at'
        WHEN 'kv_admin/UPDATE' THEN 'approved_at,approved_by_admin_id,preflight,preflight_at,return_reason,returned_at,returned_by_admin_id,status,updated_at'
        ELSE '' END;
      IF got IS DISTINCT FROM want THEN
        RAISE EXCEPTION '0268: % % columns on payout_batches are [%], expected [%]', r, cols, got, want;
      END IF;
    END LOOP;
  END LOOP;

  -- 268.3: no plpgsql trigger function in public (outside an extension) searches anything but public, pg_temp
  SELECT string_agg(p.proname, ', ') INTO bad FROM pg_proc p JOIN pg_language l ON l.oid = p.prolang
   WHERE p.pronamespace = 'public'::regnamespace AND p.prorettype = 'trigger'::regtype AND l.lanname = 'plpgsql'
     AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_proc'::regclass AND d.objid = p.oid AND d.deptype = 'e')
     AND NOT (coalesce(p.proconfig, '{}') @> ARRAY['search_path=public, pg_temp']);
  IF bad IS NOT NULL THEN
    RAISE EXCEPTION '0268: trigger functions without search_path = public, pg_temp: %', bad;
  END IF;

  -- 268.4
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'trg_bank_accounts_penny_id_kept' AND tgrelid = 'bank_accounts'::regclass) THEN
    RAISE EXCEPTION '0268: trg_bank_accounts_penny_id_kept missing';
  END IF;

  -- 268.6
  IF position('DSR_ERASURE_COMPLETED_BY_EXECUTOR (0268)' IN pg_get_functiondef('assert_dsr_moves()'::regprocedure)) = 0 THEN
    RAISE EXCEPTION '0268: assert_dsr_moves() did not land';
  END IF;

  -- 268.7: the trigger fires on user_id and tenant_id too
  SELECT string_agg(a.attname, ',' ORDER BY a.attname) INTO got
    FROM pg_trigger t JOIN LATERAL unnest(t.tgattr::int2[]) k(n) ON true
    JOIN pg_attribute a ON a.attrelid = t.tgrelid AND a.attnum = k.n
   WHERE t.tgrelid = 'user_tenant_roles'::regclass AND t.tgname = 'trg_utr_no_support_desk_role';
  IF got IS DISTINCT FROM 'approved_at,deleted_at,is_active,role_id,tenant_id,user_id' THEN
    RAISE EXCEPTION '0268: trg_utr_no_support_desk_role fires on [%], expected user_id and tenant_id among them', got;
  END IF;

  -- 268.8
  SELECT coalesce(string_agg(a.attname, ',' ORDER BY a.attname), '') INTO got
    FROM pg_attribute a WHERE a.attrelid = 'subscriptions'::regclass AND a.attnum > 0 AND NOT a.attisdropped
     AND has_column_privilege('kv_relay', 'subscriptions', a.attname, 'UPDATE');
  IF got IS DISTINCT FROM 'pending_effective_date,pending_plan_id,pending_price_minor,pending_reason,plan_id,price_minor,updated_at'
     OR has_table_privilege('kv_relay', 'subscriptions', 'UPDATE') OR has_any_column_privilege('kv_relay', 'subscriptions', 'INSERT')
     OR NOT has_table_privilege('kv_relay', 'subscriptions', 'SELECT') THEN
    RAISE EXCEPTION '0268: kv_relay on subscriptions is [%] (UPDATE), expected the plan-change job''s seven columns, no INSERT, SELECT kept', got;
  END IF;

  -- 268.9a
  SELECT coalesce(string_agg(a.attname, ',' ORDER BY a.attname), '') INTO got
    FROM pg_attribute a WHERE a.attrelid = 'sms_spend_daily'::regclass AND a.attnum > 0 AND NOT a.attisdropped
     AND has_column_privilege('kv_app', 'sms_spend_daily', a.attname, 'UPDATE');
  IF got IS DISTINCT FROM 'alert_cap_at,alert_threshold_at,estimated_paise,exempt_sends,refused,segments,sends,updated_at'
     OR has_table_privilege('kv_app', 'sms_spend_daily', 'UPDATE') OR has_table_privilege('kv_app', 'sms_spend_daily', 'INSERT')
     OR has_table_privilege('kv_app', 'sms_spend_daily', 'DELETE') OR NOT has_column_privilege('kv_app', 'sms_spend_daily', 'day', 'INSERT') THEN
    RAISE EXCEPTION '0268: kv_app on sms_spend_daily is not the budget path''s columns (UPDATE [%])', got;
  END IF;

  -- 268.9b: no 0252 money-notice version serves without a named approval
  IF EXISTS (SELECT 1 FROM notification_templates t JOIN notification_template_versions v ON v.id = t.serving_version_id
              WHERE v.reason LIKE 'PC-56 NOTIFY-1b (0252):%') THEN
    RAISE EXCEPTION '0268: a 0252 money-notice version still serves without its approver named';
  END IF;

  -- 268.10
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'payout_batches'::regclass
              AND conname IN ('ck_payout_batch_approval_evidence', 'ck_payout_batch_maker_ne_checker') AND NOT convalidated)
     AND NOT EXISTS (SELECT 1 FROM payout_batches LIMIT 1) THEN
    RAISE EXCEPTION '0268: an empty payout_batches left a 0268 CHECK NOT VALID';
  END IF;
END $$;
