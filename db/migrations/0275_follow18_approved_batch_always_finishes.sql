-- ==================================================================================================================
-- MIGRATION 0275 — PC-56 FOLLOW-18 · AN APPROVED BATCH ALWAYS FINISHES.
--   D-1  a payout that was NEVER SENT to the provider and sits `queued` in a signed (approved / executing) batch more than 72 h past the
--        batch's execute_at leaves that batch, UNPAID: it stays `queued`, batch_id → NULL, and waits for a new two-person batch — the
--        same release shape as a rejected (0268) or expired (0274) batch. Once no such item remains the batch closes through the
--        EXISTING close (PayoutBatchService.closeFinished / batchCloseVerdict, unchanged) with what was actually settled. Behind
--        `payout_batch_stall_release` (NEW, seeded OFF).
-- (Brief `wave-reports/brief_follow18.md`; the survey is `build_follow18_notes.md` §0. F17-2: an approved batch stalled for ever behind
-- one payout the claim skips — the ₹1 check, or the executor off — and, because uq_payout_batch_pending covers 'approved', blocked every
-- later prepare / submit of its type.)
--
-- **MONEY TERRITORY — LAW 9, ON THE FOUNDER'S LIST (the lead signs).** This file moves no money, writes no ledger row, calls no wallet,
-- widens no CHECK and GRANTS NOTHING. On a money table it changes TWO places of the payouts trigger assert_payout_batch_approved() and
-- nothing else (275.2; 275.3 proves it in the database):
--   (1) THE RELEASE ARM (one line): RELEASE — batch_id → NULL, the payout staying queued — is ALSO admitted from an 'approved' or
--       'executing' batch, ONLY for a payout that was never sent, ONLY 72 h past the batch's execute_at:
--         OLD.auto_attempts = 0 AND OLD.gateway_payout_id IS NULL AND OLD.failure_code IS NULL AND OLD.failure_reason IS NULL
--         AND OLD.next_retry_at IS NULL AND the batch's execute_at IS NOT NULL AND now() > execute_at + interval '72 hours'.
--       The never-sent condition is checked HERE, in the trigger, for every role (the owner included) — not only in code.
--   (2) ONE NEW REFUSAL, PAYOUT_ATTEMPTS_KEPT (0275): auto_attempts never goes down, and the way back into the queue (failed → queued)
--       must raise it. WHY (the survey, S-4 P4): at HEAD the only way back into `queued` after INSERT is failed → queued (0268), but it
--       left no durable mark — kv_relay (status grant only) could write processing → failed → queued on an unbatched payout, status
--       only, and kv_app could do it without counting the attempt. With (2), `queued AND auto_attempts = 0` PROVES the payout has never
--       left the queue since INSERT — never claimed, so (PayoutService.execute's one caller claims first, in its own committed
--       transaction) never sent. requeueFailed already raises the counter; nothing lowers it; so (2) refuses only moves no code makes.
--       This is the one deviation from the brief's "one-clause change", recorded for the lead (notes §2).
-- WHY 72 h (PAYOUT_BATCH_STALL_GRACE_HOURS in payout-batch.state.ts; TODO: a platform setting): three times the longest retry backoff
--   step (24 h), a weekend plus a bank holiday for a payee to fix a ₹1-check failure, 864 executor ticks.
-- NOT CHANGED: every other line of 0274's body, verbatim, messages included (275.3: the new body IS 0274's with exactly that line
-- replaced and exactly that block inserted). RELEASE from executed / failed / open / pending_approval / returned stays REFUSED, and from
-- approved / executing for ANY payout with an attempt, a provider reference, a failure or a backoff, or before the grace
-- (harden2-payout-gate.integration.spec.ts). A `processing` payout is never released: the RELEASE arm is the queued → queued branch only.
-- 0273's batch trigger, ck_payout_batch_*, uq_payout_batch_pending and every grant are unchanged and asserted below. The close is not
-- edited: a released payout was never `success`, so Σ success (total_minor) is the same with or without it; count is the grouped count.
--
-- Runner: db/scripts/migrate.js wraps this file in ONE transaction and records it in schema_migrations.
-- NEVER edit an applied migration — add a new numbered one. (0001–0274 are applied; nothing here edits them. 275.2 RE-CREATES 0274's
-- assert_payout_batch_approved() after asserting the live body is still 0274's — the 0257 / 0260 / 0268 / 0274 pattern. 0268's and
-- 0274's own self-checks are not edited; 275.3 is the 0275 self-check.)
--
-- THE FLAG (275.1; feature_flags row, INSERT … ON CONFLICT (key) DO NOTHING, the 0243 / 0274 precedent; seed core/0009 carries the same
-- row, OFF):
--   payout_batch_stall_release   PLATFORM-WIDE (ON only at 100 % with no rules). apps/api PayoutBatchStallReleaseClock
--                                (`payout-batch-stall-release`, every 60 min, core/jobs/clock-cadence.ts). OFF ⇒ the clock reads the
--                                flag FIRST and opens no kv_relay connection: no query, nothing is released.
-- THE PATH (no grant; the FOLLOW-11 R-1 / 17b pattern):
--   kv_relay FINDS the stalled batches (PayoutBatchRepository.findStalledForRelease: approved / executing, past the grace, holding a
--     never-sent queued payout; kv_relay already reads every column of payout_batches (0143) and of payouts). No lock, no write.
--   kv_app, under RLS in the batch's own tenant (PayoutBatchStallReleaseService.release, actor 'system'), re-reads the batch FOR UPDATE,
--     asks payout-batch.state.ts (Law 5), locks its queued payouts, releases the never-sent ones (batch_id, updated_at: 0143 / 0260's
--     grant) with the never-sent condition restated in the WHERE, writes ONE audit row PER RELEASED PAYOUT (actor NULL, role system) and
--     ONE outbox event `payments.payout_batch_items_released` → `payout.batch_items_released` to the maker — one transaction.
--
-- THE NOTICE (275.1b) — payout.batch_items_released (important, push + in-app, opt-out allowed) → the batch's maker
--   (payout_batches.prepared_by, `makerUserId`). Variables: executeOn (DD/MM/YYYY, the India day of execute_at), payoutCount. No amount.
--   Copy in seed core/0007 (en / hi / gu).
--
-- REVERSAL (hand-run; harmless while payout_batch_stall_release is OFF, because OFF writes nothing):
--   re-run 0274's 274.2 CREATE OR REPLACE FUNCTION assert_payout_batch_approved() block verbatim (it drops BOTH 0275 changes);
--   DELETE FROM feature_flags WHERE key = 'payout_batch_stall_release';   -- (and seed core/0009's row)
--   (the notification_events row may stay: an event nobody emits sends nothing)
--   A payout already released stays queued and unbatched — the next prepared batch claims it, and two people sign for it there.
-- ==================================================================================================================

-- ------------------------------------------------------------------------------------------------------------------
-- 275.0  PREFLIGHT NOTICE — counts only; NOTHING rewritten
-- ------------------------------------------------------------------------------------------------------------------
DO $$
DECLARE n_stuck int; n_stuck_batches int; n_marked_zero int;
BEGIN
  -- what the first tick (flag ON) would release: never-sent queued payouts in signed batches past the grace
  SELECT count(*), count(DISTINCT p.batch_id) INTO n_stuck, n_stuck_batches FROM payouts p JOIN payout_batches b ON b.id = p.batch_id
   WHERE p.status = 'queued' AND b.status IN ('approved', 'executing') AND b.execute_at IS NOT NULL AND now() > b.execute_at + interval '72 hours'
     AND p.auto_attempts = 0 AND p.gateway_payout_id IS NULL AND p.failure_code IS NULL AND p.failure_reason IS NULL AND p.next_retry_at IS NULL;
  -- history the attempts rule cannot reach: a queued payout with no counted attempt but a failure or provider mark (never released by 275.2)
  SELECT count(*) INTO n_marked_zero FROM payouts
   WHERE status = 'queued' AND auto_attempts = 0
     AND (gateway_payout_id IS NOT NULL OR failure_code IS NOT NULL OR failure_reason IS NOT NULL OR next_retry_at IS NOT NULL);
  RAISE NOTICE '0275 (FOLLOW-18) preflight: % never-sent queued payout(s) in % signed batch(es) past the 72 h grace (released on the first tick once payout_batch_stall_release is ON); % queued payout(s) with no counted attempt but a failure / provider / backoff mark (never released). Nothing rewritten.',
    n_stuck, n_stuck_batches, n_marked_zero;
END $$;

-- ------------------------------------------------------------------------------------------------------------------
-- 275.1  THE FLAG — OFF (Law 10)
-- ------------------------------------------------------------------------------------------------------------------
INSERT INTO feature_flags (key, description, is_enabled, rollout_pct, rules) VALUES
  ('payout_batch_stall_release', 'PC-56 FOLLOW-18 D-1 (MONEY TERRITORY; Law 9): the hourly payout-batch-stall-release clock takes a payout that was NEVER SENT to the provider (queued, no attempt, no provider reference, no failure, no backoff) out of a signed (approved / executing) batch more than 72 h past its execute_at: batch_id cleared, the payout stays queued and unpaid, and the next batch needs two people again (the payouts trigger refuses any other payout, 0275). The batch then closes through the existing close with what was actually settled. One audit row per payout (actor system); the maker is told (payout.batch_items_released). Moves no money. Platform-wide: ON only at 100 % with no targeting rules. OFF = the clock reads this flag and runs no query. Migration 0275 carries the same row.', false, 100, '{}')
ON CONFLICT (key) DO NOTHING;

-- 275.1b THE NOTICE — catalogue; copy in seed core/0007
INSERT INTO notification_events (code, default_name, priority, default_channels, user_can_opt_out, batchable) VALUES
  ('payout.batch_items_released', 'Unsent payouts left an approved payout batch', 'important', '["push","inapp"]', true, false)
ON CONFLICT (code) DO NOTHING;

-- ------------------------------------------------------------------------------------------------------------------
-- 275.2  THE PAYOUTS TRIGGER — the never-sent release from a signed batch past the grace; the attempts rule; nothing else
-- ------------------------------------------------------------------------------------------------------------------
-- Body guard: the live body must still be 0274's (its exact source, by md5, and its markers). If a later file changed it, this one would
-- silently undo that change. The old source is kept for 275.3, which proves the new body differs from it by exactly the two changes.
DO $$
DECLARE src text := (SELECT prosrc FROM pg_proc WHERE oid = 'assert_payout_batch_approved()'::regprocedure);
BEGIN
  IF md5(src) <> '8a396c20563381b0af7aac24f6704a29'
     OR position('PAYOUT_ILLEGAL_TRANSITION (0268)' IN src) = 0
     OR position('kv_payout_destination_owned(OLD.bank_account_id' IN src) = 0
     OR position('COALESCE(release_from IN (''rejected'', ''expired''), false)) THEN   -- 0274 (FOLLOW-17b)' IN src) = 0
     OR position('(0275)' IN src) > 0 THEN
    RAISE EXCEPTION '0275: assert_payout_batch_approved() is no longer 0274''s body — re-derive 275.2 by hand';
  END IF;
END $$;

CREATE TEMP TABLE _m0275_old_body ON COMMIT DROP AS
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

  -- 0275 (FOLLOW-18): the attempt counter is the durable mark of a payout that has been out of the queue. It never goes down, and the
  -- way back into the queue (failed -> queued) must raise it — so a queued payout whose counter is 0 has never left the queue: never
  -- claimed, never sent. The never-sent RELEASE from a signed batch (below) stands on this.
  IF NEW.auto_attempts < OLD.auto_attempts OR (OLD.status = 'failed' AND NEW.status = 'queued' AND NEW.auto_attempts <= OLD.auto_attempts) THEN
    RAISE EXCEPTION 'payout %: auto_attempts never goes down, and failed -> queued must raise it (% -> %) — PAYOUT_ATTEMPTS_KEPT (0275)',
      OLD.id, OLD.auto_attempts, NEW.auto_attempts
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
      IF NOT (COALESCE(attach_to = 'pending_approval' AND attach_tenant = NEW.tenant_id, false) OR COALESCE(release_from IN ('rejected', 'expired'), false) OR COALESCE(release_from IN ('approved', 'executing') AND OLD.auto_attempts = 0 AND OLD.gateway_payout_id IS NULL AND OLD.failure_code IS NULL AND OLD.failure_reason IS NULL AND OLD.next_retry_at IS NULL AND EXISTS (SELECT 1 FROM public.payout_batches sb WHERE sb.id = OLD.batch_id AND sb.execute_at IS NOT NULL AND now() > sb.execute_at + interval '72 hours'), false)) THEN   -- 0274 (FOLLOW-17b): an expired batch releases as a rejected one does; 0275 (FOLLOW-18): a NEVER-SENT payout leaves a signed batch 72 h past its execute_at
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
-- 275.3  SELF-CHECK (0268's and 0274's own self-checks are not edited; this is 0275's)
-- ------------------------------------------------------------------------------------------------------------------
DO $$
DECLARE
  old_src text := (SELECT src FROM _m0275_old_body);
  new_src text := (SELECT prosrc FROM pg_proc WHERE oid = 'assert_payout_batch_approved()'::regprocedure);
  old_line text := '      IF NOT (COALESCE(attach_to = ''pending_approval'' AND attach_tenant = NEW.tenant_id, false) OR COALESCE(release_from IN (''rejected'', ''expired''), false)) THEN   -- 0274 (FOLLOW-17b): an expired batch releases as a rejected one does';
  new_line text := '      IF NOT (COALESCE(attach_to = ''pending_approval'' AND attach_tenant = NEW.tenant_id, false) OR COALESCE(release_from IN (''rejected'', ''expired''), false) OR COALESCE(release_from IN (''approved'', ''executing'') AND OLD.auto_attempts = 0 AND OLD.gateway_payout_id IS NULL AND OLD.failure_code IS NULL AND OLD.failure_reason IS NULL AND OLD.next_retry_at IS NULL AND EXISTS (SELECT 1 FROM public.payout_batches sb WHERE sb.id = OLD.batch_id AND sb.execute_at IS NOT NULL AND now() > sb.execute_at + interval ''72 hours''), false)) THEN   -- 0274 (FOLLOW-17b): an expired batch releases as a rejected one does; 0275 (FOLLOW-18): a NEVER-SENT payout leaves a signed batch 72 h past its execute_at';
  anchor text := E'  IF NEW.batch_id IS DISTINCT FROM OLD.batch_id THEN\n';
  block text := E'  -- 0275 (FOLLOW-18): the attempt counter is the durable mark of a payout that has been out of the queue. It never goes down, and the\n  -- way back into the queue (failed -> queued) must raise it — so a queued payout whose counter is 0 has never left the queue: never\n  -- claimed, never sent. The never-sent RELEASE from a signed batch (below) stands on this.\n  IF NEW.auto_attempts < OLD.auto_attempts OR (OLD.status = \'failed\' AND NEW.status = \'queued\' AND NEW.auto_attempts <= OLD.auto_attempts) THEN\n    RAISE EXCEPTION \'payout %: auto_attempts never goes down, and failed -> queued must raise it (% -> %) — PAYOUT_ATTEMPTS_KEPT (0275)\',\n      OLD.id, OLD.auto_attempts, NEW.auto_attempts\n      USING ERRCODE = \'check_violation\';\n  END IF;\n\n';
  got text;
BEGIN
  -- the new body IS 0274's with exactly the release line replaced and exactly the attempts block inserted before the batch_id rules
  -- (each of the old line and the anchor was there once)
  IF old_src IS NULL OR (length(old_src) - length(replace(old_src, old_line, ''))) <> length(old_line)
     OR (length(old_src) - length(replace(old_src, anchor, ''))) <> length(anchor)
     OR replace(replace(old_src, old_line, new_line), anchor, block || anchor) IS DISTINCT FROM new_src THEN
    RAISE EXCEPTION '0275: assert_payout_batch_approved() is not 0274''s body with exactly the release line and the attempts block changed';
  END IF;
  -- the new release arm: signed batches only, every never-sent term, the grace — and never a settled or a draft batch status
  IF position('release_from IN (''approved'', ''executing'')' IN new_line) = 0
     OR position('OLD.auto_attempts = 0' IN new_line) = 0 OR position('OLD.gateway_payout_id IS NULL' IN new_line) = 0
     OR position('OLD.failure_code IS NULL' IN new_line) = 0 OR position('OLD.failure_reason IS NULL' IN new_line) = 0
     OR position('OLD.next_retry_at IS NULL' IN new_line) = 0
     OR position('sb.execute_at IS NOT NULL AND now() > sb.execute_at + interval ''72 hours''' IN new_line) = 0
     OR position('''executed''' IN new_line) > 0 OR position('''failed''' IN new_line) > 0 OR position('''open''' IN new_line) > 0
     OR position('NEW.auto_attempts < OLD.auto_attempts' IN block) = 0 OR position('PAYOUT_ATTEMPTS_KEPT (0275)' IN block) = 0 THEN
    RAISE EXCEPTION '0275: the never-sent release arm or the attempts rule is not as written';
  END IF;
  -- 0268's and 0274's pins still hold on the live body
  IF position('PAYOUT_ILLEGAL_TRANSITION (0268)' IN new_src) = 0 OR position('kv_payout_destination_owned(OLD.bank_account_id' IN new_src) = 0
     OR position('PAYOUT_IMMUTABLE_FIELD (0260, 0268)' IN new_src) = 0 OR position('PAYOUT_BATCH_NOT_DUE (0257)' IN new_src) = 0
     OR position('COALESCE(release_from IN (''rejected'', ''expired''), false)' IN new_src) = 0 THEN
    RAISE EXCEPTION '0275: a 0268 / 0274 pin of the payout gate is gone';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_proc WHERE oid = 'assert_payout_batch_approved()'::regprocedure AND proconfig @> ARRAY['search_path=public, pg_temp'])
     OR NOT EXISTS (SELECT 1 FROM pg_trigger t WHERE t.tgrelid = 'payouts'::regclass AND t.tgname = 'trg_payout_batch_approved'
                      AND t.tgfoid = 'assert_payout_batch_approved()'::regprocedure AND t.tgenabled = 'O') THEN
    RAISE EXCEPTION '0275: assert_payout_batch_approved() lost its search_path or its enabled trg_payout_batch_approved';
  END IF;
  -- 0273's batch trigger is untouched (this file re-creates only the payouts trigger)
  IF position('(0273)' IN pg_get_functiondef('assert_payout_batch_moves()'::regprocedure)) = 0
     OR position('(0275)' IN pg_get_functiondef('assert_payout_batch_moves()'::regprocedure)) > 0 THEN
    RAISE EXCEPTION '0275: assert_payout_batch_moves() is not 0273''s body';
  END IF;
  -- NO GRANT: the path runs on privileges every role already held — asserted (0274's exact sets), so a later edit cannot slip one in.
  SELECT string_agg(r || '/' || p || ':' || cols, ' ' ORDER BY r, p, tbl) INTO got FROM (
    SELECT r, p, t.tbl, string_agg(a.attname, ',' ORDER BY a.attname) AS cols
      FROM unnest(ARRAY['kv_app', 'kv_relay']) r, unnest(ARRAY['UPDATE']) p, unnest(ARRAY['payouts', 'payout_batches']) t(tbl),
           pg_attribute a
     WHERE a.attrelid = t.tbl::regclass AND a.attnum > 0 AND NOT a.attisdropped AND has_column_privilege(r, t.tbl, a.attname, p)
     GROUP BY r, p, t.tbl ORDER BY r, p, t.tbl) s;
  IF got IS DISTINCT FROM 'kv_app/UPDATE:count,cut_off_at,decided_at,decided_by,decision_note,execute_at,items_total_minor,preflight,prepared_at,prepared_by,status,updated_at kv_app/UPDATE:auto_attempts,batch_id,failure_code,failure_reason,gateway_payout_id,ledger_txn_id,next_retry_at,priority,status,updated_at kv_relay/UPDATE:count,executed_at,status,total_minor,updated_at kv_relay/UPDATE:status,updated_at' THEN
    RAISE EXCEPTION '0275: UPDATE privileges on payouts / payout_batches changed: %', got;
  END IF;
  IF has_table_privilege('kv_app', 'payouts', 'UPDATE') OR has_table_privilege('kv_app', 'payout_batches', 'UPDATE')
     OR has_table_privilege('kv_relay', 'payouts', 'UPDATE') OR has_table_privilege('kv_relay', 'payout_batches', 'UPDATE')
     OR has_any_column_privilege('kv_relay', 'payout_batches', 'INSERT')
     OR NOT has_table_privilege('kv_relay', 'payout_batches', 'SELECT') OR NOT has_table_privilege('kv_relay', 'payouts', 'SELECT') THEN
    RAISE EXCEPTION '0275: a table-wide write appeared on payouts / payout_batches, or kv_relay lost its read of them';
  END IF;
  -- uq_payout_batch_pending still covers pending_approval and approved only (a batch that closes frees its type)
  IF NOT EXISTS (SELECT 1 FROM pg_indexes WHERE indexname = 'uq_payout_batch_pending' AND indexdef LIKE '%pending_approval%approved%' AND indexdef NOT LIKE '%expired%') THEN
    RAISE EXCEPTION '0275: uq_payout_batch_pending is not 0143''s (pending_approval, approved)';
  END IF;
  -- the flag is OFF; the notice is catalogued
  IF NOT EXISTS (SELECT 1 FROM feature_flags WHERE key = 'payout_batch_stall_release' AND is_enabled = false) THEN
    RAISE EXCEPTION '0275: payout_batch_stall_release must exist and be OFF';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM notification_events WHERE code = 'payout.batch_items_released') THEN
    RAISE EXCEPTION '0275: payout.batch_items_released is not catalogued';
  END IF;
END $$;
