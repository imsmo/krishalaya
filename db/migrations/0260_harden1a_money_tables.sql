-- ==================================================================================================================
-- MIGRATION 0260 — PC-56 HARDEN-1a · THE MONEY TABLES TRUST NO ONE (column grants on payouts; the payout gate judges OLD and NEW;
-- kv_admin out of the ledger; a ₹1 verification is bound to the account details it checked).
-- Runner: db/scripts/migrate.js wraps this file in ONE transaction and records it in schema_migrations.
-- NEVER edit an applied migration — add a new numbered one. (0001–0259 are applied; nothing here edits them. 260.2 RE-CREATES
-- 0257's `assert_payout_batch_approved()` after asserting 0257's body is what is live — the 0257 pattern.)
-- REFUSING DIRECTION ONLY: every statement below removes a power or adds a refusal. NO money movement, NO ledger posting shape,
-- NO flag, NO widened grant, NO row rewritten. wallet-service is untouched.
-- LISTED FOR CODEOWNERS / THE FOUNDER'S REVIEW (Law 9): it touches the grants on ledger_entries, ledger_transactions,
-- wallet_accounts and payouts.
-- ==================================================================================================================
--
-- WHY (REVIEW-1, review1/G1_money_core.md FINDINGS; the probes are G1's P4–P9 and R1):
--   G1-F1 (HIGH)  the payout trigger judged NEW.batch_id / NEW.bank_account_id / NEW.purpose_id, so ONE UPDATE could detach a payout
--                 from its unapproved batch (P4) or re-point it to another tenant's verified account (P5) and still reach processing.
--   G1-F2 (HIGH)  kv_relay (BYPASSRLS), kv_app and kv_wallet held table-wide UPDATE on payouts, amount_minor included (P7).
--   G1-F3 (MED)   the trigger function had no `SET search_path`: a TEMP payout_batches / lookup_values shadowed the real ones (P8, P9).
--   G1-F4 (MED)   the destination rule only looked at `NEW.status = 'processing'`: queued → success in one statement skipped the ₹1
--                 gate (P6); and an INSERT straight into processing was unchecked (the trigger was UPDATE-only).
--   G1-F5/F13     a ₹1 verification was not bound to the account: vault_ref / ifsc / account_last4 could change on a verified account
--                 and it stayed verified (R1) — reachable from any tenant's kv_app for a person-level (tenant_id NULL) account.
--   G1-F6 (HIGH)  kv_admin held INSERT/UPDATE/DELETE/TRUNCATE on ledger_entries, ledger_transactions, wallet_accounts (0014 GRANT ALL)
--                 and TRUNCATE on payouts (0114 revoked I/U/D only). TRUNCATE skips the row-level append-only trigger.
--
-- THE SURVEY (wave-reports/build_harden1a_notes.md has the full tables; every writer, the role it runs as, the columns it sets):
--   payouts UPDATE, kv_app (UnitOfWork):
--     PayoutRepository.update ................. status, gateway_payout_id, failure_code, failure_reason, ledger_txn_id, updated_at
--     PayoutBatchRepository.claimTenantQueuedIntoBatch  batch_id (NULL → a batch just opened 'pending_approval'), updated_at
--     PayoutBatchRepository.releaseClaims ..... batch_id (→ NULL, after the batch was set 'rejected' in the same tx), updated_at
--     PayoutBatchRepository.requeueFailed ..... status (failed → queued), batch_id (→ NULL), auto_attempts, next_retry_at, updated_at
--     PayoutRepository.promoteToWageLane ...... priority, updated_at — BookingClockedOutHandler, RETIRED (unregistered, TENANT-SW-b
--                                                F-11); its only remaining caller is payout-batch.integration.spec, through uow (kv_app)
--   payouts UPDATE, kv_relay: PayoutRepository.claimQueued (the cadence claim) — status, updated_at. Nothing else.
--   payouts UPDATE / INSERT, kv_wallet: NONE (the in-process client assumes kv_wallet only around ledger writes; wallet-service has no
--     payouts SQL).
--   payouts INSERT (kv_app): PayoutRepository.insertIdempotent, LoanDisbursementRepository.insertPayout, CoopPayoutRepository.insertPayout
--     — every one inserts status 'queued' (the domain entity is born queued; the two run repositories write the literal).
--   admin-api (kv_admin): writes payout_batches (approve / return / preflight) and wallet_accounts (RecordFreeze:
--     is_frozen, freeze_reason, updated_by, updated_at). NO write to ledger_entries, ledger_transactions, payouts or bank_accounts.
--   bank_accounts: BankAccountRepository.insert / unsetPrimary (is_primary), BankValidationRepository.writeAccountResult (penny_*),
--     and DPDP erasure (kv_dsr_erasure_execute, 0245 → 0256) which nulls ifsc / account_last4 / holder_name / upi_id and replaces
--     vault_ref IN THE SAME UPDATE that sets deleted_at. Nothing else edits the frozen columns.
--
-- WHAT IS TRUE AFTER THIS FILE:
--   260.1  payouts column grants. Table-wide UPDATE revoked from kv_app, kv_relay, kv_wallet; column UPDATE granted on exactly what
--          the survey found. kv_wallet also loses INSERT (no writer). STOPPED ON ONE COLUMN: `batch_id` stays writable by kv_app —
--          the survey found three real writers (attach, release, requeue); 260.2 limits what a batch_id change may be instead.
--          amount_minor, tenant_id, user_id, bank_account_id, purpose_id, currency_code, created_at, idempotency_key — writable by
--          nobody but the owner. Asserted.
--   260.2  assert_payout_batch_approved() re-created (body-guarded against 0257), SET search_path = public, pg_temp:
--            • on ANY update of a payout whose OLD.status = 'queued': a change to bank_account_id, purpose_id, amount_minor,
--              currency_code, user_id or tenant_id → 23514 PAYOUT_IMMUTABLE_FIELD; a change to batch_id → 23514 PAYOUT_IMMUTABLE_FIELD
--              unless it is one of the two survey transitions, with the payout STAYING queued:
--                ATTACH   NULL → a batch in 'pending_approval'   (PayoutBatchRepository.claimTenantQueuedIntoBatch)
--                RELEASE  a batch in 'rejected' → NULL           (PayoutBatchRepository.releaseClaims)
--            • the batch, rides_batch and destination rules read OLD's values (equal to NEW's, by the rule above);
--            • the destination rule and the not-due rule apply to EVERY exit from queued except 'cancelled' and 'failed';
--          trg_payout_batch_approved re-created as BEFORE UPDATE (every column, not only OF status).
--          New trg_payout_insert_queued (BEFORE INSERT): a payout is born 'queued' or not at all (23514 PAYOUT_INSERT_NOT_QUEUED).
--   260.3  kv_admin: REVOKE ALL then GRANT SELECT on ledger_entries (and every partition, through sync_partition_privileges so new
--          partitions inherit it), ledger_transactions, wallet_accounts, payouts. KEPT, the one admin-api writer: UPDATE (is_frozen,
--          freeze_reason, updated_by, updated_at) on wallet_accounts (recon-monitor RecordFreeze). REVOKE TRUNCATE on payout_batches,
--          bank_accounts. A statement-level BEFORE TRUNCATE trigger refuses TRUNCATE on ledger_entries (parent + every existing
--          partition), ledger_transactions and payouts — for every role, the owner included.
--   260.4  trg_bank_accounts_details_frozen: once an account has a completed ₹1 check, vault_ref / ifsc / account_last4 / holder_name /
--          user_id / tenant_id cannot change (23514 BANK_ACCOUNT_DETAILS_FROZEN — add a new account instead), and an erased account
--          cannot be un-erased. ALLOWED, by name: the DPDP erasure, i.e. the same UPDATE sets deleted_at (NEW.deleted_at IS NOT NULL).
--   260.5  PREFLIGHT NOTICE: counts only; nothing rewritten.
--
-- HOW TO PROVE IT: the self-assertions below run inside this file; then
--   apps/api/src/modules/payments/__tests__/harden1a-money-tables.integration.spec.ts (P4, P5, P6, P7, INSERT as processing, R1, the
--   kv_admin TRUNCATE / UPDATE / SELECT probes, the column-grant table per role, the erasure path) and the existing payout flow specs.
--
-- REVERSAL (hand-run, in this order): re-run 0257's 257.2 CREATE OR REPLACE FUNCTION block verbatim; re-create 0114's trigger
--   (BEFORE UPDATE OF status); DROP the triggers trg_payout_insert_queued, trg_bank_accounts_details_frozen and the *_no_truncate ones
--   and their functions; re-grant what 260.1 / 260.3 revoked (the "before" ACLs are in build_harden1a_notes.md).
-- ==================================================================================================================

-- ------------------------------------------------------------------------------------------------------------------
-- 260.1  payouts: column-level UPDATE on exactly what each role's code writes (G1-F2)
-- ------------------------------------------------------------------------------------------------------------------
REVOKE UPDATE ON payouts FROM kv_app, kv_relay, kv_wallet;
REVOKE INSERT ON payouts FROM kv_wallet;          -- no kv_wallet writer of payouts exists (survey); refusing only
-- kv_app (the request tier, UnitOfWork): PayoutRepository.update; the batch attach / release / requeue; the retired wage lane (priority).
GRANT UPDATE (status, gateway_payout_id, failure_code, failure_reason, ledger_txn_id, batch_id, auto_attempts, next_retry_at,
              priority, updated_at) ON payouts TO kv_app;
-- kv_relay (the cadence claim, PayoutRepository.claimQueued): status and updated_at. Nothing else.
GRANT UPDATE (status, updated_at) ON payouts TO kv_relay;

-- ------------------------------------------------------------------------------------------------------------------
-- 260.2  THE GUARANTEE judges OLD and NEW (G1-F1, F3, F4)
-- ------------------------------------------------------------------------------------------------------------------
-- Body guard: the live body must still be 0257's. If a later file changed it, this one would silently undo that change.
DO $$
DECLARE body text := pg_get_functiondef('assert_payout_batch_approved()'::regprocedure);
BEGIN
  IF position('PAYOUT_DESTINATION_NOT_VERIFIED (0257, kv_bank_account_verified)' IN body) = 0
     OR position('PAYOUT_BATCH_NOT_DUE (0257)' IN body) = 0
     OR position('IF NEW.status = ''processing'' AND NOT kv_payout_destination_verified(NEW.bank_account_id) THEN' IN body) = 0
     OR position('rides the batch; it may not leave queued without an approved batch (two-person rule, 0174)' IN body) = 0
     OR position('money may only leave an approved batch (two-person rule)' IN body) = 0
     OR position('PAYOUT_IMMUTABLE_FIELD' IN body) > 0 THEN
    RAISE EXCEPTION '0260: assert_payout_batch_approved() is no longer 0257''s body — re-derive 260.2 by hand';
  END IF;
END $$;

CREATE OR REPLACE FUNCTION assert_payout_batch_approved() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  batch_status text;
  batch_execute_at timestamptz;
  rides boolean;
  attach_to text;
  release_from text;
BEGIN
  IF OLD.status <> 'queued' THEN
    RETURN NEW;
  END IF;

  -- 0260 (HARDEN-1a, G1-F1): what a queued payout IS cannot change under it. The rules below judge these columns, so a change in
  -- the same statement would let the payout be judged on values it does not carry when it leaves (P4, P5).
  IF NEW.bank_account_id IS DISTINCT FROM OLD.bank_account_id
     OR NEW.purpose_id IS DISTINCT FROM OLD.purpose_id
     OR NEW.amount_minor IS DISTINCT FROM OLD.amount_minor
     OR NEW.currency_code IS DISTINCT FROM OLD.currency_code
     OR NEW.user_id IS DISTINCT FROM OLD.user_id
     OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id THEN
    RAISE EXCEPTION 'payout %: bank_account_id, purpose_id, amount_minor, currency_code, user_id and tenant_id cannot change while it is queued — PAYOUT_IMMUTABLE_FIELD (0260)',
      OLD.id
      USING ERRCODE = 'check_violation';
  END IF;

  IF NEW.batch_id IS DISTINCT FROM OLD.batch_id THEN
    -- Exactly the two transitions the HARDEN-1a survey found, and only while the payout STAYS queued:
    --   ATTACH  NULL → a batch in 'pending_approval'  — PayoutBatchRepository.claimTenantQueuedIntoBatch (the maker prepares a batch);
    --   RELEASE a batch in 'rejected' → NULL          — PayoutBatchRepository.releaseClaims (the checker rejected it, same tx).
    -- (failed → queued with batch_id cleared — requeueFailed — starts from OLD.status 'failed' and never reaches this line.)
    IF OLD.batch_id IS NULL THEN
      SELECT status INTO attach_to FROM public.payout_batches WHERE id = NEW.batch_id;
    END IF;
    IF NEW.batch_id IS NULL THEN
      SELECT status INTO release_from FROM public.payout_batches WHERE id = OLD.batch_id;
    END IF;
    IF NEW.status = 'queued' AND (attach_to = 'pending_approval' OR release_from = 'rejected') THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'payout %: batch_id may change only NULL -> a pending_approval batch, or a rejected batch -> NULL, while it stays queued (% -> %) — PAYOUT_IMMUTABLE_FIELD (0260)',
      OLD.id, OLD.batch_id, NEW.batch_id
      USING ERRCODE = 'check_violation';
  END IF;

  IF NEW.status = 'queued' THEN
    RETURN NEW;
  END IF;

  -- From here: an exit from queued. Every column judged below is OLD's (equal to NEW's, by the two refusals above).

  -- 0257 (FOLLOW-1a, D-1/D-2) + 0260 (G1-F4): money leaves only for a destination that passed the ₹1 check and the name rule and is
  -- still active — on EVERY exit from queued except 'cancelled' and 'failed' (neither sends money; cancelling returns it).
  IF NEW.status NOT IN ('cancelled', 'failed') AND NOT kv_payout_destination_verified(OLD.bank_account_id) THEN
    RAISE EXCEPTION 'payout %: destination % has not passed its ₹1 check and name rule, or is no longer active — PAYOUT_DESTINATION_NOT_VERIFIED (0257, kv_bank_account_verified)',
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

-- The trigger fires on an UPDATE of ANY column (0114's was `OF status`, so a batch_id / bank_account_id change alone never reached it).
DROP TRIGGER IF EXISTS trg_payout_batch_approved ON payouts;
CREATE TRIGGER trg_payout_batch_approved
  BEFORE UPDATE ON payouts
  FOR EACH ROW
  EXECUTE FUNCTION assert_payout_batch_approved();

-- A payout is born queued or not at all (G1-F4: INSERT straight into processing was unchecked). Every code INSERT writes 'queued'.
CREATE OR REPLACE FUNCTION assert_payout_insert_queued() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF NEW.status IS DISTINCT FROM 'queued' THEN
    RAISE EXCEPTION 'payout %: a payout may only be inserted as queued (got %) — PAYOUT_INSERT_NOT_QUEUED (0260)', NEW.id, NEW.status
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS trg_payout_insert_queued ON payouts;
CREATE TRIGGER trg_payout_insert_queued
  BEFORE INSERT ON payouts
  FOR EACH ROW
  EXECUTE FUNCTION assert_payout_insert_queued();

-- ------------------------------------------------------------------------------------------------------------------
-- 260.3  kv_admin out of the ledger (G1-F6) + no TRUNCATE of append-only history
-- ------------------------------------------------------------------------------------------------------------------
REVOKE ALL ON ledger_entries, ledger_transactions, wallet_accounts, payouts FROM kv_admin;
GRANT SELECT ON ledger_entries, ledger_transactions, wallet_accounts, payouts TO kv_admin;
-- KEPT, the one admin-api writer (recon-monitor ReconRepository.setFrozen — the RecordFreeze maker-checker act):
GRANT UPDATE (is_frozen, freeze_reason, updated_by, updated_at) ON wallet_accounts TO kv_admin;
REVOKE TRUNCATE ON payout_batches, bank_accounts FROM kv_admin;

-- Every ledger_entries partition gets the parent's narrowed ACL through 0077/0078's own procedure — the one ensure_partitions() calls
-- for every new partition, so a future partition inherits the narrowed set from the parent.
DO $$
DECLARE child record;
BEGIN
  FOR child IN SELECT c.relname FROM pg_inherits i JOIN pg_class c ON c.oid = i.inhrelid
                WHERE i.inhparent = 'ledger_entries'::regclass ORDER BY 1 LOOP
    CALL sync_partition_privileges('ledger_entries', child.relname);
  END LOOP;
END $$;

CREATE OR REPLACE FUNCTION refuse_truncate_money_history() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  RAISE EXCEPTION '% is money history: TRUNCATE is refused for every role (Golden Law 2; 0260 HARDEN-1a) — MONEY_HISTORY_NO_TRUNCATE',
    TG_TABLE_NAME
    USING ERRCODE = 'insufficient_privilege';
END;
$$;
-- Statement-level (TRUNCATE fires no row trigger). A trigger on a partitioned parent does NOT fire for a TRUNCATE aimed at one
-- partition, and is not cloned onto new partitions, so every EXISTING partition gets its own; a FUTURE partition is covered by
-- privilege (only the owner holds TRUNCATE, and sync_partition_privileges copies the parent's narrowed ACL) — named in the notes.
DO $$
DECLARE t text;
BEGIN
  FOR t IN SELECT unnest(ARRAY['ledger_entries', 'ledger_transactions', 'payouts'])
           UNION ALL
           SELECT c.relname::text FROM pg_inherits i JOIN pg_class c ON c.oid = i.inhrelid WHERE i.inhparent = 'ledger_entries'::regclass
  LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS %I ON %I', t || '_no_truncate', t);
    EXECUTE format('CREATE TRIGGER %I BEFORE TRUNCATE ON %I FOR EACH STATEMENT EXECUTE FUNCTION refuse_truncate_money_history()',
                   t || '_no_truncate', t);
  END LOOP;
END $$;

-- ------------------------------------------------------------------------------------------------------------------
-- 260.4  a ₹1 verification is bound to what it checked (G1-F5, F13)
-- ------------------------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION assert_bank_account_details_frozen() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE checked boolean;
BEGIN
  IF NEW.vault_ref IS NOT DISTINCT FROM OLD.vault_ref
     AND NEW.ifsc IS NOT DISTINCT FROM OLD.ifsc
     AND NEW.account_last4 IS NOT DISTINCT FROM OLD.account_last4
     AND NEW.holder_name IS NOT DISTINCT FROM OLD.holder_name
     AND NEW.user_id IS NOT DISTINCT FROM OLD.user_id
     AND NEW.tenant_id IS NOT DISTINCT FROM OLD.tenant_id
     AND NOT (OLD.deleted_at IS NOT NULL AND NEW.deleted_at IS NULL) THEN
    RETURN NEW;
  END IF;
  -- A completed ₹1 check: the account row's own memory of one (penny_validation_id is written only with a result; penny_verified_at
  -- only for a pass), or a completed bank_account_validations row. The row's own columns hold even where RLS hides the check row
  -- (a person-level account, tenant_id NULL, edited from another tenant's session — G1-F13).
  checked := OLD.penny_validation_id IS NOT NULL OR OLD.penny_verified_at IS NOT NULL
             OR EXISTS (SELECT 1 FROM public.bank_account_validations v WHERE v.bank_account_id = OLD.id AND v.completed_at IS NOT NULL);
  IF NOT checked THEN
    RETURN NEW;
  END IF;
  -- ALLOWED, by name: DPDP erasure (kv_dsr_erasure_execute, 0245 → 0256) nulls / replaces these columns in the SAME UPDATE that sets
  -- deleted_at — the account then stops being a destination (kv_payout_destination_verified reads deleted_at IS NULL).
  IF NEW.deleted_at IS NOT NULL THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'bank account %: it has a completed ₹1 check, so vault_ref, ifsc, account_last4, holder_name, user_id and tenant_id are frozen and an erased account stays erased; add a new account instead — BANK_ACCOUNT_DETAILS_FROZEN (0260)',
    OLD.id
    USING ERRCODE = 'check_violation';
END;
$$;
DROP TRIGGER IF EXISTS trg_bank_accounts_details_frozen ON bank_accounts;
CREATE TRIGGER trg_bank_accounts_details_frozen
  BEFORE UPDATE OF vault_ref, ifsc, account_last4, holder_name, user_id, tenant_id, deleted_at ON bank_accounts
  FOR EACH ROW
  EXECUTE FUNCTION assert_bank_account_details_frozen();

-- ------------------------------------------------------------------------------------------------------------------
-- Self-assertions: the final grants and the gates, read back from the catalog.
-- ------------------------------------------------------------------------------------------------------------------
DO $$
DECLARE
  r text; col text; got text; want text;
  protected text[] := ARRAY['amount_minor', 'tenant_id', 'user_id', 'bank_account_id', 'purpose_id', 'currency_code', 'created_at',
                            'idempotency_key'];
  body text := pg_get_functiondef('assert_payout_batch_approved()'::regprocedure);
BEGIN
  -- 260.1: no table-wide UPDATE on payouts for any app role; the column sets are exactly the survey's.
  FOREACH r IN ARRAY ARRAY['kv_app', 'kv_relay', 'kv_wallet', 'kv_admin', 'kv_readonly'] LOOP
    IF has_table_privilege(r, 'payouts', 'UPDATE') THEN
      RAISE EXCEPTION '0260: % still holds table-wide UPDATE on payouts', r;
    END IF;
    FOREACH col IN ARRAY protected LOOP
      IF has_column_privilege(r, 'payouts', col, 'UPDATE') THEN
        RAISE EXCEPTION '0260: % may UPDATE payouts.% — only the migration owner may', r, col;
      END IF;
    END LOOP;
    SELECT string_agg(a.attname, ',' ORDER BY a.attname) INTO got
      FROM pg_attribute a WHERE a.attrelid = 'payouts'::regclass AND a.attnum > 0 AND NOT a.attisdropped
       AND has_column_privilege(r, 'payouts', a.attname, 'UPDATE');
    want := CASE r
      WHEN 'kv_app' THEN 'auto_attempts,batch_id,failure_code,failure_reason,gateway_payout_id,ledger_txn_id,next_retry_at,priority,status,updated_at'
      WHEN 'kv_relay' THEN 'status,updated_at'
      ELSE NULL END;
    IF got IS DISTINCT FROM want THEN
      RAISE EXCEPTION '0260: % UPDATE columns on payouts are [%], expected [%]', r, got, want;
    END IF;
  END LOOP;
  IF has_table_privilege('kv_wallet', 'payouts', 'INSERT') THEN
    RAISE EXCEPTION '0260: kv_wallet still holds INSERT on payouts';
  END IF;

  -- 260.2
  IF position('PAYOUT_IMMUTABLE_FIELD' IN body) = 0 OR position('kv_payout_destination_verified(OLD.bank_account_id)' IN body) = 0 THEN
    RAISE EXCEPTION '0260: assert_payout_batch_approved() did not land (PAYOUT_IMMUTABLE_FIELD / the OLD destination read)';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_proc WHERE oid = 'assert_payout_batch_approved()'::regprocedure
                    AND proconfig @> ARRAY['search_path=public, pg_temp']) THEN
    RAISE EXCEPTION '0260: assert_payout_batch_approved() search_path is not public, pg_temp';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_trigger t WHERE t.tgname = 'trg_payout_batch_approved' AND t.tgrelid = 'payouts'::regclass
                    AND t.tgfoid = 'assert_payout_batch_approved()'::regprocedure AND cardinality(t.tgattr::int2[]) = 0
                    AND (t.tgtype & 16) <> 0 AND (t.tgtype & 2) <> 0) THEN
    RAISE EXCEPTION '0260: trg_payout_batch_approved is not BEFORE UPDATE (all columns) on payouts';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_trigger t WHERE t.tgname = 'trg_payout_insert_queued' AND t.tgrelid = 'payouts'::regclass
                    AND (t.tgtype & 4) <> 0) THEN
    RAISE EXCEPTION '0260: trg_payout_insert_queued (BEFORE INSERT) missing on payouts';
  END IF;

  -- 260.3: kv_admin keeps SELECT only (plus the freeze columns), on the parent and every partition.
  FOR r IN SELECT 'ledger_entries' UNION ALL SELECT 'ledger_transactions' UNION ALL SELECT 'wallet_accounts' UNION ALL SELECT 'payouts'
           UNION ALL SELECT c.relname::text FROM pg_inherits i JOIN pg_class c ON c.oid = i.inhrelid WHERE i.inhparent = 'ledger_entries'::regclass
  LOOP
    IF NOT has_table_privilege('kv_admin', r, 'SELECT') THEN
      RAISE EXCEPTION '0260: kv_admin lost SELECT on %', r;
    END IF;
    IF has_table_privilege('kv_admin', r, 'INSERT') OR has_table_privilege('kv_admin', r, 'UPDATE')
       OR has_table_privilege('kv_admin', r, 'DELETE') OR has_table_privilege('kv_admin', r, 'TRUNCATE')
       OR has_table_privilege('kv_admin', r, 'TRIGGER') OR has_table_privilege('kv_admin', r, 'REFERENCES') THEN
      RAISE EXCEPTION '0260: kv_admin still holds a write / TRUNCATE / TRIGGER / REFERENCES privilege on %', r;
    END IF;
    IF r <> 'wallet_accounts' AND has_any_column_privilege('kv_admin', r, 'UPDATE') THEN
      RAISE EXCEPTION '0260: kv_admin holds a column UPDATE on %', r;
    END IF;
    IF (r = 'ledger_entries' OR r = 'ledger_transactions' OR r = 'payouts' OR r LIKE 'ledger_entries_%')
       AND NOT EXISTS (SELECT 1 FROM pg_trigger t WHERE t.tgrelid = r::regclass AND t.tgname = r || '_no_truncate'
                         AND (t.tgtype & 32) <> 0 AND (t.tgtype & 2) <> 0 AND (t.tgtype & 1) = 0) THEN
      RAISE EXCEPTION '0260: % has no statement-level BEFORE TRUNCATE refusal', r;
    END IF;
  END LOOP;
  SELECT string_agg(a.attname, ',' ORDER BY a.attname) INTO got
    FROM pg_attribute a WHERE a.attrelid = 'wallet_accounts'::regclass AND a.attnum > 0 AND NOT a.attisdropped
     AND has_column_privilege('kv_admin', 'wallet_accounts', a.attname, 'UPDATE');
  IF got IS DISTINCT FROM 'freeze_reason,is_frozen,updated_at,updated_by' THEN
    RAISE EXCEPTION '0260: kv_admin UPDATE columns on wallet_accounts are [%], expected the freeze columns only', got;
  END IF;
  IF has_table_privilege('kv_admin', 'payout_batches', 'TRUNCATE') OR has_table_privilege('kv_admin', 'bank_accounts', 'TRUNCATE') THEN
    RAISE EXCEPTION '0260: kv_admin still holds TRUNCATE on payout_batches / bank_accounts';
  END IF;
  -- Nobody but the owner may TRUNCATE the history (any app role, any partition).
  FOREACH r IN ARRAY ARRAY['kv_app', 'kv_relay', 'kv_wallet', 'kv_admin', 'kv_readonly'] LOOP
    IF EXISTS (SELECT 1 FROM pg_class c WHERE (c.oid IN ('ledger_entries'::regclass, 'ledger_transactions'::regclass, 'payouts'::regclass)
                                               OR c.oid IN (SELECT inhrelid FROM pg_inherits WHERE inhparent = 'ledger_entries'::regclass))
                 AND has_table_privilege(r, c.oid, 'TRUNCATE')) THEN
      RAISE EXCEPTION '0260: % holds TRUNCATE on money history', r;
    END IF;
  END LOOP;

  -- 260.4
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'trg_bank_accounts_details_frozen' AND tgrelid = 'bank_accounts'::regclass) THEN
    RAISE EXCEPTION '0260: trg_bank_accounts_details_frozen missing';
  END IF;
END $$;

-- ------------------------------------------------------------------------------------------------------------------
-- 260.5  PREFLIGHT NOTICE — counts only; NOTHING rewritten
-- ------------------------------------------------------------------------------------------------------------------
DO $$
DECLARE n_attached int; n_rejected int; n_unverified int; n_frozen int; n_not_queued int;
BEGIN
  SELECT count(*) INTO n_attached FROM payouts p JOIN payout_batches b ON b.id = p.batch_id
   WHERE p.status = 'queued' AND b.status = 'pending_approval';
  SELECT count(*) INTO n_rejected FROM payouts p JOIN payout_batches b ON b.id = p.batch_id
   WHERE p.status = 'queued' AND b.status NOT IN ('pending_approval', 'approved', 'executing');
  SELECT count(*) INTO n_unverified FROM payouts p WHERE p.status = 'queued' AND NOT kv_payout_destination_verified(p.bank_account_id);
  SELECT count(*) INTO n_frozen FROM bank_accounts ba
   WHERE ba.deleted_at IS NULL AND (ba.penny_validation_id IS NOT NULL OR ba.penny_verified_at IS NOT NULL
         OR EXISTS (SELECT 1 FROM bank_account_validations v WHERE v.bank_account_id = ba.id AND v.completed_at IS NOT NULL));
  SELECT count(*) INTO n_not_queued FROM payouts p WHERE p.status = 'processing' AND p.gateway_payout_id IS NULL;
  RAISE NOTICE '0260 (HARDEN-1a): % queued payout(s) sit in a pending_approval batch (they leave only via approval, or RELEASE on rejection); % queued payout(s) sit in a batch in another non-paying status (their batch_id can no longer be cleared except from a rejected batch); % queued payout(s) wait for a verified destination; % active bank account(s) now have frozen details; % payout(s) are processing with no gateway id. Nothing rewritten.',
    n_attached, n_rejected, n_unverified, n_frozen, n_not_queued;
END $$;
