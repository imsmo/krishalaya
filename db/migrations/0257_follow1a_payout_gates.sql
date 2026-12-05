-- ==================================================================================================================
-- MIGRATION 0257 — PC-56 FOLLOW-1a · THE PAYOUT GATES (a member's own withdrawal passes the ₹1 check; an approved batch pays
-- at its execute_at and not before).
-- Runner: db/scripts/migrate.js wraps this file in ONE transaction and records it in schema_migrations.
-- NEVER edit an applied migration — add a new numbered one. (0001–0256 are applied; nothing here edits them. 257.2 RE-CREATES
-- 0174's `assert_payout_batch_approved()` — 0114's trigger binds to it by name — after asserting 0174's body is what is live.)
-- Touches NO wallet / ledger table, adds NO money movement and NO posting shape, switches NO flag. It only ever REFUSES MORE.
-- LISTED FOR CODEOWNERS / THE FOUNDER'S REVIEW (Law 9) ANYWAY: it changes WHO may receive money and WHEN, on every payout.
-- ==================================================================================================================
--
-- FOUNDER DOORS (2026-12-05, lead-applied under his standing mandate; each is his to confirm or reopen):
--   D-1 (Q-M1) a member's own withdrawal must pass 0255's gate — the ₹1 check AND the name rule (or a second person's manual
--       approval) — exactly as kv_bank_account_verified() defines it; no exemption ·
--   D-2 (Q-M2) no purpose is exempt; a UPI destination waits for VPA validation (a later wave) ·
--   D-3 (Q-M3) PayoutBatchService.runBatch + the unwired WagePriorityLaneJob are deleted (code only; nothing here) ·
--   D-4 (Q-M4) an approved batch pays at its execute_at and not before, on the DATABASE clock now().
--
-- WHAT WAS TRUE (survey_follow1.md C-1, C-3; verified in code by the lead):
--   • `PayoutService.requestPayout` never read kv_bank_account_verified(); `execute` read only the vault token; the cadence claim
--     passed every unbatched payout; and this trigger looked only at BATCHES. The 0255 header's claim that the gate is read by
--     "every payout pre-flight" was false for the commonest payout of all (a NOTE in apps/api/PAYMENTS-GO-LIVE.md corrects it;
--     0255 is not edited).
--   • The claim's `EXISTS … b.status IN ('approved','executing')` never read `execute_at`, so an approved batch was paid on the
--     next 5-minute tick whatever time the maker set and the checker signed.
--
-- WHAT IS TRUE AFTER THIS FILE:
--   257.1  `kv_payout_destination_verified(bank_account_id)` — ONE definer lookup answering "may money go to this account": the row
--          exists, is active (`deleted_at IS NULL`), and passes kv_bank_account_verified(penny_verified_at, penny_name_result). It
--          returns a boolean and nothing else. WHY A DEFINER AND NOT A GRANT: the claim role (kv_relay) has held ZERO privilege on
--          bank_accounts since 0078 — table-wide or column-restricted — and that is a permanent pinned regression
--          (ledger-privilege-boundary.integration.spec, ZERO_KV_RELAY_NEED). A column SELECT would hand the worker the penny columns
--          of every account in every tenant to answer a yes/no; the definer hands it the yes/no. EXECUTE: kv_app (the request tier;
--          the trigger runs as the updating role) and kv_relay (the claim) only — revoked from PUBLIC.
--          `deleted_at IS NULL` is the one addition to 0255's reading, and it only refuses more: DPDP-1's erasure (0245) soft-deletes
--          the account and destroys its vault token but keeps the penny columns, so kv_bank_account_verified() alone reads TRUE on
--          an erased account.
--   257.2  `assert_payout_batch_approved()` (0114 → 0174) is re-created with 0174's rules unchanged and TWO more refusals on the
--          money-moving edge `queued → processing`, for batched and unbatched payouts alike (ERRCODE 23514, named messages):
--            • PAYOUT_DESTINATION_NOT_VERIFIED — the destination fails 257.1;
--            • PAYOUT_BATCH_NOT_DUE — the payout's batch has an `execute_at` later than now() (NULL = as soon as approved, which is
--              what executionVerdict() in domain/payout-approval.ts says).
--          `queued → cancelled` is untouched (a cancellation returns money; it never needs the destination).
--   257.3  PREFLIGHT NOTICE (D-16: count, rewrite nothing): how many QUEUED payouts this file now holds back, and why.
--
-- REVERSAL (hand-run, in this order):
--   re-run 0174's `CREATE OR REPLACE FUNCTION assert_payout_batch_approved()` block (174.5) verbatim;
--   DROP FUNCTION kv_payout_destination_verified(uuid);
-- ==================================================================================================================

-- ------------------------------------------------------------------------------------------------------------------
-- 257.1  THE DESTINATION LOOKUP — one boolean, for the claim role that may not read bank_accounts
-- ------------------------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION kv_payout_destination_verified(p_bank_account_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT COALESCE((
    SELECT ba.deleted_at IS NULL AND kv_bank_account_verified(ba.penny_verified_at, ba.penny_name_result)
      FROM bank_accounts ba
     WHERE ba.id = p_bank_account_id
  ), false)
$$;
REVOKE ALL ON FUNCTION kv_payout_destination_verified(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION kv_payout_destination_verified(uuid) TO kv_app, kv_relay;
COMMENT ON FUNCTION kv_payout_destination_verified(uuid) IS
  'PC-56 FOLLOW-1a (0257, founder D-1/D-2): may money go to this bank account? It exists, is active (deleted_at IS NULL) and passes kv_bank_account_verified() (0255: the ₹1 check AND the name rule, or a second person''s approval). Returns a boolean only. SECURITY DEFINER because kv_relay (the payout claim) holds no privilege on bank_accounts (0078) and must not; read by the payout claim and by assert_payout_batch_approved() on queued -> processing.';

-- ------------------------------------------------------------------------------------------------------------------
-- 257.2  THE GUARANTEE: the payout trigger, re-created with two more refusals on queued -> processing
-- ------------------------------------------------------------------------------------------------------------------
-- Drift guard: the live body must still be 0174's (the rides_batch refusal and the batch-status refusal). If a later file
-- changed it, this one would silently undo that change — so it refuses to run instead.
DO $$
DECLARE body text := pg_get_functiondef('assert_payout_batch_approved()'::regprocedure);
BEGIN
  IF position('rides the batch; it may not leave queued without an approved batch (two-person rule, 0174)' IN body) = 0
     OR position('money may only leave an approved batch (two-person rule)' IN body) = 0
     OR position('which does not exist; a batched payout cannot execute without an approved batch' IN body) = 0 THEN
    RAISE EXCEPTION '0257: assert_payout_batch_approved() is no longer 0174''s body — re-derive 257.2 by hand';
  END IF;
END $$;

CREATE OR REPLACE FUNCTION assert_payout_batch_approved() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  batch_status text;
  batch_execute_at timestamptz;
  rides boolean;
BEGIN
  IF OLD.status <> 'queued' OR NEW.status = 'queued' THEN
    RETURN NEW;
  END IF;

  -- 0257 (FOLLOW-1a, D-1/D-2): money leaves only for a destination that passed the ₹1 check and the name rule, and is still
  -- active. Every payout, every purpose, batched or not. The claim skips such a payout quietly (the manners); this refuses.
  IF NEW.status = 'processing' AND NOT kv_payout_destination_verified(NEW.bank_account_id) THEN
    RAISE EXCEPTION 'payout %: destination % has not passed its ₹1 check and name rule, or is no longer active — PAYOUT_DESTINATION_NOT_VERIFIED (0257, kv_bank_account_verified)',
      NEW.id, NEW.bank_account_id
      USING ERRCODE = 'check_violation';
  END IF;

  IF NEW.batch_id IS NULL THEN
    -- 0174: a purpose declaring rides_batch may not leave queued without a batch (and so without two signatures).
    SELECT COALESCE((lv.meta->>'rides_batch')::boolean, false) INTO rides FROM lookup_values lv WHERE lv.id = NEW.purpose_id;
    IF COALESCE(rides, false) AND NEW.status NOT IN ('cancelled') THEN
      RAISE EXCEPTION 'payout % has a purpose that rides the batch; it may not leave queued without an approved batch (two-person rule, 0174)', NEW.id
        USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;

  SELECT status, execute_at INTO batch_status, batch_execute_at FROM payout_batches WHERE id = NEW.batch_id;
  IF batch_status IS NULL THEN
    RAISE EXCEPTION 'payout % names batch % which does not exist; a batched payout cannot execute without an approved batch',
      NEW.id, NEW.batch_id
      USING ERRCODE = 'check_violation';
  END IF;
  IF batch_status NOT IN ('approved','executing') THEN
    RAISE EXCEPTION 'payout % belongs to batch % in status %; money may only leave an approved batch (two-person rule)',
      NEW.id, NEW.batch_id, batch_status
      USING ERRCODE = 'check_violation';
  END IF;
  -- 0257 (FOLLOW-1a, D-4): an approved batch pays at its execute_at and not before — the database clock, the one the claim reads.
  -- NULL execute_at = as soon as approved (executionVerdict, domain/payout-approval.ts).
  IF NEW.status = 'processing' AND batch_execute_at IS NOT NULL AND batch_execute_at > now() THEN
    RAISE EXCEPTION 'payout % belongs to batch % which is not due until % — PAYOUT_BATCH_NOT_DUE (0257)',
      NEW.id, NEW.batch_id, batch_execute_at
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
-- The trigger `trg_payout_batch_approved` (0114: BEFORE UPDATE OF status ON payouts) binds to the function by name.

-- Assertions: the gate landed, the trigger still binds it, and the claim role reads the yes/no — and still nothing of bank_accounts.
DO $$
DECLARE body text := pg_get_functiondef('assert_payout_batch_approved()'::regprocedure);
BEGIN
  IF position('PAYOUT_DESTINATION_NOT_VERIFIED' IN body) = 0 OR position('PAYOUT_BATCH_NOT_DUE' IN body) = 0 THEN
    RAISE EXCEPTION '0257: the two refusals did not land in assert_payout_batch_approved()';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_trigger t JOIN pg_proc p ON p.oid = t.tgfoid
                  WHERE t.tgname = 'trg_payout_batch_approved' AND t.tgrelid = 'payouts'::regclass
                    AND p.proname = 'assert_payout_batch_approved' AND NOT t.tgisinternal) THEN
    RAISE EXCEPTION '0257: trg_payout_batch_approved no longer binds assert_payout_batch_approved() on payouts';
  END IF;
  IF NOT has_function_privilege('kv_relay', 'kv_payout_destination_verified(uuid)', 'EXECUTE')
     OR NOT has_function_privilege('kv_app', 'kv_payout_destination_verified(uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION '0257: kv_relay / kv_app cannot execute kv_payout_destination_verified(uuid)';
  END IF;
  IF has_function_privilege('public', 'kv_payout_destination_verified(uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION '0257: kv_payout_destination_verified(uuid) is executable by PUBLIC';
  END IF;
  IF has_table_privilege('kv_relay', 'bank_accounts', 'SELECT')
     OR has_any_column_privilege('kv_relay', 'bank_accounts', 'SELECT') THEN
    RAISE EXCEPTION '0257: kv_relay must hold no privilege on bank_accounts (0078) — the claim reads the definer lookup instead';
  END IF;
  -- The claim role reads the batch's status and execute_at (0079 granted SELECT on payout_batches; asserted, not assumed).
  IF NOT has_column_privilege('kv_relay', 'payout_batches', 'execute_at', 'SELECT')
     OR NOT has_column_privilege('kv_relay', 'payout_batches', 'status', 'SELECT') THEN
    RAISE EXCEPTION '0257: kv_relay cannot read payout_batches.status / execute_at';
  END IF;
END $$;

-- ------------------------------------------------------------------------------------------------------------------
-- 257.3  PREFLIGHT NOTICE — what this file now holds back (counted; NOTHING rewritten, D-16)
-- ------------------------------------------------------------------------------------------------------------------
DO $$
DECLARE n_dest int; n_due int; n_upi int;
BEGIN
  SELECT count(*) INTO n_dest FROM payouts p WHERE p.status = 'queued' AND NOT kv_payout_destination_verified(p.bank_account_id);
  SELECT count(*) INTO n_upi FROM payouts p JOIN bank_accounts ba ON ba.id = p.bank_account_id
   WHERE p.status = 'queued' AND ba.account_kind = 'upi' AND NOT kv_payout_destination_verified(p.bank_account_id);
  SELECT count(*) INTO n_due FROM payouts p JOIN payout_batches b ON b.id = p.batch_id
   WHERE p.status = 'queued' AND b.status IN ('approved','executing') AND b.execute_at IS NOT NULL AND b.execute_at > now();
  RAISE NOTICE '0257 (FOLLOW-1a): % queued payout(s) now wait for a verified destination (% of them UPI, which has no ₹1 check yet — D-2); % queued payout(s) in an approved batch now wait for its execute_at. Kept queued, money still reserved, NOT rewritten.',
    n_dest, n_upi, n_due;
END $$;
