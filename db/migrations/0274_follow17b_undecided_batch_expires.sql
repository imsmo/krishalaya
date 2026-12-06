-- ==================================================================================================================
-- MIGRATION 0274 — PC-56 FOLLOW-17b · AN UNDECIDED BATCH EXPIRES; ITS PAYOUTS WAIT, UNPAID.
--   E-1  a pending_approval payout batch whose cut-off has passed with no decision moves pending_approval → expired (the
--        payout-batch-expiry clock, apps/api), and its payouts are released back to the queue exactly as a rejection releases them —
--        behind `payout_batch_expiry` (NEW, seeded OFF).
-- (Briefs `wave-reports/brief_follow17.md` §D E-1 and `brief_follow17b.md`. FOLLOW-17 STOPPED E-1 (build_follow17_notes.md §1): 0268's
-- payouts trigger released a payout only from a REJECTED batch. The lead's Law 9 decision of 2026-12-06, under the founder's delegation,
-- resolves that STOP with ONE widening and only this one — his to confirm or reopen.)
--
-- **MONEY-ADJACENT — LAW 9, ON THE FOUNDER'S LIST (the lead signs).** This file moves no money, writes no ledger row, calls no wallet,
-- widens no CHECK and GRANTS NOTHING. What it changes on a money table is exactly ONE line of 0268's payouts trigger
-- assert_payout_batch_approved() (274.2): the RELEASE shape — batch_id → NULL while the payout stays queued — is admitted from an
-- 'expired' batch as it already is from a 'rejected' one:
--     COALESCE(release_from = 'rejected', false)   →   COALESCE(release_from IN ('rejected', 'expired'), false)
-- WHY (the lead): an expired batch is a decision nobody took — the same as a rejection. Its payouts must be free for the next batch,
-- which needs two people again. Without this line an expired batch would pin its payouts for ever: ATTACH needs OLD.batch_id IS NULL,
-- the claim needs an approved / executing batch, and the release refused 'expired' (FOLLOW-17 probe, records-scripts/follow17).
-- The payout stays `queued`, its amount, destination, purpose, payee and tenant stay frozen (0260's rule, unchanged), nothing is paid.
-- NOT CHANGED: every other line of 0268's body — verbatim, its messages included (274.3 proves it: the new body IS the old body with
-- that one line replaced). RELEASE from approved / executing / executed / failed / open / pending_approval / returned stays REFUSED
-- (PAYOUT_IMMUTABLE_FIELD (0260, 0268)); harden2-payout-gate.integration.spec.ts walks every batch status. 0272 / 0273's batch trigger
-- (assert_payout_batch_moves) is untouched: it already admits pending_approval → expired (payout-batch.state.ts) and writes no decision
-- column for it, so app.user_id is not involved. ck_payout_batch_*, uq_payout_batch_pending (0143: pending_approval, approved only —
-- an expired batch frees the next prepare / submit of its type) and every grant are unchanged and asserted below.
-- Runner: db/scripts/migrate.js wraps this file in ONE transaction and records it in schema_migrations.
-- NEVER edit an applied migration — add a new numbered one. (0001–0273 are applied; nothing here edits them. 274.2 RE-CREATES 0268's
-- assert_payout_batch_approved() after asserting the live body is still 0268's — the 0257 / 0260 / 0268 / 0270 / 0272 / 0273 pattern.
-- 0268's own self-check is not edited; 274.3 is the 0274 self-check.)
--
-- THE FLAG (274.1; feature_flags row, INSERT … ON CONFLICT (key) DO NOTHING, the 0243 / 0269 / 0270 / 0272 precedent; seed core/0009
-- carries the same row, OFF):
--   payout_batch_expiry   PLATFORM-WIDE (ON only at 100 % with no rules). apps/api PayoutBatchExpiryClock (`payout-batch-expiry`, every
--                         15 min, core/jobs/clock-cadence.ts). OFF ⇒ the clock reads the flag FIRST and opens no kv_relay connection: no
--                         query on payout_batches, nothing expires, nothing is released.
-- THE PATH (no grant; the FOLLOW-11 R-1 pattern):
--   kv_relay FINDS the due batches (PayoutBatchRepository.findDueForExpiry: SELECT id, tenant_id … WHERE status = 'pending_approval' AND
--     cut_off_at <= now(); kv_relay already reads every column of payout_batches — 0143). No lock, no write as kv_relay.
--   kv_app, under RLS in the batch's own tenant (PayoutBatchExpiryService.expire, actor 'system'), re-reads the batch FOR UPDATE, asks
--     payout-batch.state.ts (Law 5), writes status = 'expired' (status, updated_at: 0268 / 0273's grant), releases its claims with the
--     REJECT PATH'S OWN SQL (PayoutBatchRepository.releaseClaims — batch_id, updated_at: 0143 / 0260's grant), writes ONE audit row
--     (actor NULL, role system) and ONE outbox event `payments.payout_batch_expired` → `payout.batch_expired` to the maker — one
--     transaction. An already-expired (or decided) batch is never touched again.
--
-- THE NOTICE (274.1b) — payout.batch_expired (important, push + in-app, opt-out allowed) → the batch's maker (payout_batches.prepared_by,
--   `makerUserId` in the payload). Variables: executeOn (DD/MM/YYYY, the India day of execute_at), payoutCount. No amount. Copy in seed
--   core/0007 (en / hi / gu).
--
-- REVERSAL (hand-run; harmless while payout_batch_expiry is OFF, because OFF writes nothing):
--   re-run 0268's 268.1 CREATE OR REPLACE FUNCTION assert_payout_batch_approved() block verbatim;
--   DELETE FROM feature_flags WHERE key = 'payout_batch_expiry';   -- (and seed core/0009's row)
--   (the notification_events row may stay: an event nobody emits sends nothing)
--   A batch already expired stays expired (terminal); a payout already released stays queued and unbatched — the next batch claims it.
-- ==================================================================================================================

-- ------------------------------------------------------------------------------------------------------------------
-- 274.1  THE FLAG — OFF (Law 10)
-- ------------------------------------------------------------------------------------------------------------------
INSERT INTO feature_flags (key, description, is_enabled, rollout_pct, rules) VALUES
  ('payout_batch_expiry', 'PC-56 FOLLOW-17b E-1 (MONEY-ADJACENT; Law 9): the 15-minute payout-batch-expiry clock moves a pending_approval payout batch whose cut_off_at has passed undecided to expired (payout-batch.state.ts), releases its payouts back to the queue exactly as a rejection does (batch_id cleared; they stay queued and unpaid; the next batch needs two people again), writes one audit row (actor system) and tells the maker (payout.batch_expired). Approved batches are never touched. Moves no money. Platform-wide: ON only at 100 % with no targeting rules. OFF = the clock reads this flag and runs no query. Migration 0274 carries the same row.', false, 100, '{}')
ON CONFLICT (key) DO NOTHING;

-- 274.1b THE NOTICE — catalogue; copy in seed core/0007
INSERT INTO notification_events (code, default_name, priority, default_channels, user_can_opt_out, batchable) VALUES
  ('payout.batch_expired', 'A payout batch expired without a decision', 'important', '["push","inapp"]', true, false)
ON CONFLICT (code) DO NOTHING;

-- ------------------------------------------------------------------------------------------------------------------
-- 274.2  THE PAYOUTS TRIGGER — RELEASE from an expired batch, as from a rejected one; nothing else
-- ------------------------------------------------------------------------------------------------------------------
-- Body guard: the live body must still be 0268's (its exact source, by md5, and its markers). If a later file changed it, this one would
-- silently undo that change. The old source is kept for 274.3, which proves the new body differs from it by that one line only.
DO $$
DECLARE src text := (SELECT prosrc FROM pg_proc WHERE oid = 'assert_payout_batch_approved()'::regprocedure);
BEGIN
  IF md5(src) <> 'feaa2b29fd1b55149b95775d3fd36121'
     OR position('PAYOUT_ILLEGAL_TRANSITION (0268)' IN src) = 0
     OR position('kv_payout_destination_owned(OLD.bank_account_id' IN src) = 0
     OR position('COALESCE(release_from = ''rejected'', false)' IN src) = 0
     OR position('(0274)' IN src) > 0 THEN
    RAISE EXCEPTION '0274: assert_payout_batch_approved() is no longer 0268''s body — re-derive 274.2 by hand';
  END IF;
END $$;
CREATE TEMP TABLE _m0274_old_body ON COMMIT DROP AS
  SELECT prosrc AS src FROM pg_proc WHERE oid = 'assert_payout_batch_approved()'::regprocedure;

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
      IF NOT (COALESCE(attach_to = 'pending_approval' AND attach_tenant = NEW.tenant_id, false) OR COALESCE(release_from IN ('rejected', 'expired'), false)) THEN   -- 0274 (FOLLOW-17b): an expired batch releases as a rejected one does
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

-- ------------------------------------------------------------------------------------------------------------------
-- 274.3  SELF-CHECK (0268's own self-check is not edited; this is 0274's)
-- ------------------------------------------------------------------------------------------------------------------
DO $$
DECLARE
  old_src text := (SELECT src FROM _m0274_old_body);
  new_src text := (SELECT prosrc FROM pg_proc WHERE oid = 'assert_payout_batch_approved()'::regprocedure);
  old_line text := '      IF NOT (COALESCE(attach_to = ''pending_approval'' AND attach_tenant = NEW.tenant_id, false) OR COALESCE(release_from = ''rejected'', false)) THEN';
  new_line text := '      IF NOT (COALESCE(attach_to = ''pending_approval'' AND attach_tenant = NEW.tenant_id, false) OR COALESCE(release_from IN (''rejected'', ''expired''), false)) THEN   -- 0274 (FOLLOW-17b): an expired batch releases as a rejected one does';
  got text;
BEGIN
  -- ONE line changed, every other line verbatim: the new body IS 0268's with exactly that line replaced (and the old line was there once)
  IF old_src IS NULL OR (length(old_src) - length(replace(old_src, old_line, ''))) <> length(old_line)
     OR replace(old_src, old_line, new_line) IS DISTINCT FROM new_src THEN
    RAISE EXCEPTION '0274: assert_payout_batch_approved() is not 0268''s body with exactly the one release line widened to (rejected, expired)';
  END IF;
  -- 0268's own pins still hold on the live body (its self-check's 268.1 markers)
  IF position('PAYOUT_ILLEGAL_TRANSITION (0268)' IN new_src) = 0 OR position('kv_payout_destination_owned(OLD.bank_account_id' IN new_src) = 0
     OR position('PAYOUT_IMMUTABLE_FIELD (0260, 0268)' IN new_src) = 0 OR position('''approved''' IN new_line) > 0 THEN
    RAISE EXCEPTION '0274: a 0268 pin of the payout gate is gone';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_proc WHERE oid = 'assert_payout_batch_approved()'::regprocedure AND proconfig @> ARRAY['search_path=public, pg_temp'])
     OR NOT EXISTS (SELECT 1 FROM pg_trigger t WHERE t.tgrelid = 'payouts'::regclass AND t.tgname = 'trg_payout_batch_approved'
                      AND t.tgfoid = 'assert_payout_batch_approved()'::regprocedure AND t.tgenabled = 'O') THEN
    RAISE EXCEPTION '0274: assert_payout_batch_approved() lost its search_path or its enabled trg_payout_batch_approved';
  END IF;
  -- 0273's batch trigger is untouched (this file re-creates only the payouts trigger)
  IF position('(0273)' IN pg_get_functiondef('assert_payout_batch_moves()'::regprocedure)) = 0
     OR position('(0274)' IN pg_get_functiondef('assert_payout_batch_moves()'::regprocedure)) > 0 THEN
    RAISE EXCEPTION '0274: assert_payout_batch_moves() is not 0273''s body';
  END IF;

  -- NO GRANT: the path runs on privileges every role already held — asserted, so a later edit of this file cannot slip one in.
  SELECT string_agg(r || '/' || p || ':' || cols, ' ' ORDER BY r, p, tbl) INTO got FROM (
    SELECT r, p, t.tbl, string_agg(a.attname, ',' ORDER BY a.attname) AS cols
      FROM unnest(ARRAY['kv_app', 'kv_relay']) r, unnest(ARRAY['UPDATE']) p, unnest(ARRAY['payouts', 'payout_batches']) t(tbl),
           pg_attribute a
     WHERE a.attrelid = t.tbl::regclass AND a.attnum > 0 AND NOT a.attisdropped AND has_column_privilege(r, t.tbl, a.attname, p)
     GROUP BY r, p, t.tbl ORDER BY r, p, t.tbl) s;
  IF got IS DISTINCT FROM 'kv_app/UPDATE:count,cut_off_at,decided_at,decided_by,decision_note,execute_at,items_total_minor,preflight,prepared_at,prepared_by,status,updated_at kv_app/UPDATE:auto_attempts,batch_id,failure_code,failure_reason,gateway_payout_id,ledger_txn_id,next_retry_at,priority,status,updated_at kv_relay/UPDATE:count,executed_at,status,total_minor,updated_at kv_relay/UPDATE:status,updated_at' THEN
    RAISE EXCEPTION '0274: UPDATE privileges on payouts / payout_batches changed: %', got;
  END IF;
  IF has_table_privilege('kv_app', 'payouts', 'UPDATE') OR has_table_privilege('kv_app', 'payout_batches', 'UPDATE')
     OR has_table_privilege('kv_relay', 'payouts', 'UPDATE') OR has_table_privilege('kv_relay', 'payout_batches', 'UPDATE')
     OR has_any_column_privilege('kv_relay', 'payout_batches', 'INSERT') OR NOT has_table_privilege('kv_relay', 'payout_batches', 'SELECT') THEN
    RAISE EXCEPTION '0274: a table-wide write appeared on payouts / payout_batches, or kv_relay lost its read of payout_batches';
  END IF;
  -- uq_payout_batch_pending still covers pending_approval and approved only (an expired batch frees its type)
  IF NOT EXISTS (SELECT 1 FROM pg_indexes WHERE indexname = 'uq_payout_batch_pending' AND indexdef LIKE '%pending_approval%approved%' AND indexdef NOT LIKE '%expired%') THEN
    RAISE EXCEPTION '0274: uq_payout_batch_pending is not 0143''s (pending_approval, approved)';
  END IF;

  -- the flag is OFF; the notice is catalogued
  IF NOT EXISTS (SELECT 1 FROM feature_flags WHERE key = 'payout_batch_expiry' AND is_enabled = false) THEN
    RAISE EXCEPTION '0274: payout_batch_expiry must exist and be OFF';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM notification_events WHERE code = 'payout.batch_expired') THEN
    RAISE EXCEPTION '0274: payout.batch_expired is not catalogued';
  END IF;
END $$;
