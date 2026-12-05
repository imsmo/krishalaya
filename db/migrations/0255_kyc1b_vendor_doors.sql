-- ==================================================================================================================
-- MIGRATION 0255 — PC-56 KYC-1b · THE VENDOR DOORS (launch blocker 7, part 2: the vendor-neutral identity port, the ₹1 bank-account
-- check through RazorpayX Fund Account Validation, and the name rule that stands between a bank account and money).
-- Runner: db/scripts/migrate.js wraps this file in ONE transaction and records it in schema_migrations.
-- NEVER edit an applied migration — add a new numbered one. (0001–0254 are applied; nothing here edits them.)
-- Touches NO wallet / ledger table. LISTED FOR THE FOUNDER'S REVIEW (and CODEOWNERS on the payments webhook) ANYWAY, because 255.3 WRITES
-- THE COLUMN THAT OPENS EVERY PAYOUT GATE (`bank_accounts.penny_verified_at`) and 255.2 changes who is settlement-eligible (D-15).
-- ==================================================================================================================
--
-- FOUNDER DOORS (2026-12-05, lead-applied under his standing mandate; each is his to confirm or reopen):
--   D-12 never invent a vendor's API — the identity vendor (Karza / Digio) adapter is NOT written until the contract docs arrive; this file
--        only makes room for it (session shape, provider allow-list, callback lookup) · D-13 the bank's registered name must match the KYC
--        name: a server-side normalised token-set comparison, the rule a money_path setting (default: EXACT normalised token-set match);
--        the vendor's `name_match_score` is recorded, never trusted alone; anything else is `name_mismatch` → a SECOND person decides ·
--   D-14 the ₹1 is a platform cost, counted against the KYC daily cap (kyc.price_paise.bank_validation stays NULL ⇒ refused
--        kyc_price_unset; the deposit itself is its own setting, 100 paise — the documented amount) · D-15 pashupalak and dairy_farmer
--        follow the farmer rule: identity AND land.
--
-- WHAT IS TRUE AFTER THIS FILE:
--   255.1  `ekyc_sessions` takes the DigiLocker shape: `flow` (otp — the retired KYC-1a OTP sessions — | digilocker | sync), statuses
--          created → redirected → callback_received → verified | failed | expired (`pending` kept for the older OTP rows), `state_hash`
--          (sha256 of the redirect nonce — the nonce itself is never stored), `doc_type` widened to gstin, masked_id / last4 nullable
--          (a DigiLocker session knows no number until the server's own fetch), the provider an allow-list (NOT VALID: history kept), one
--          open session per (tenant, person, document), and ONE definer lookup for the unauthenticated callback HINT.
--          The new `cost_paise` column makes it a money-signal relation, so kv_relay's default-privilege INSERT/UPDATE/DELETE on it
--          (0014/0018) is REVOKED (the 0248 precedent): no relay-run code writes it — every writer is the request-tier service on
--          kv_app, and DPDP-1 erasure deletes through its SECURITY DEFINER executor (0245).
--   255.2  D-15 · `pashupalak` and `dairy_farmer` need identity (aadhaar, evidence group 2) AND their holding record, like the farmer.
--          Recorded statuses are not rewritten; the number now reading pending at the settlement gate is a NOTICE.
--   255.3  `bank_accounts.penny_name_result` + `penny_validation_id`, and the rule underneath every reader: `penny_verified_at` can only be
--          INTRODUCED together with a passing name result (match | manual_approved) — 23514 otherwise. `kv_bank_account_verified()` is the
--          ONE function the payout gates read (batch pre-flight, loans, co-op payouts, go-live, the admin realm's pre-flight).
--          Clearing / de-identifying a row (DPDP-1 erasure) is never blocked (D-16: a rule only refuses what INTRODUCES a violation).
--   255.4  `bank_account_validations` — one row per (bank account, IST budget day): our own idempotency key (RazorpayX documents no
--          idempotency header). Status moves only along the state machine; a manual decision on a name mismatch is taken by somebody who
--          is neither the account's owner nor the person who added it. NO column holds the bank's registered name — not raw, not hashed.
--          A definer lookup resolves the tenant of a `fav_…` id for the signed webhook (the HOTFIX-4 pattern: from OUR row, never notes).
--   255.5  Settings: `kyc.bank_validation.deposit_paise` (100, money_path), `kyc.bank_name_match_rule` ("exact_token_set", money_path),
--          `kyc.bank_validation.poll_after_minutes` (30).
--
-- REVERSAL (hand-run, in this order):
--   DELETE FROM setting_definitions WHERE key IN ('kyc.bank_validation.deposit_paise','kyc.bank_name_match_rule','kyc.bank_validation.poll_after_minutes');
--   ALTER TABLE bank_accounts DROP CONSTRAINT IF EXISTS fk_bank_accounts_penny_validation;
--   DROP FUNCTION bank_validation_context_for_provider_ref(varchar, varchar); DROP TABLE bank_account_validations;
--   DROP FUNCTION trg_bank_account_validations_rules();
--   DROP TRIGGER trg_bank_accounts_penny_rule ON bank_accounts; DROP FUNCTION trg_bank_accounts_penny_rule();
--   DROP FUNCTION kv_bank_account_verified(timestamptz, text);   (after reverting the readers to `penny_verified_at IS NOT NULL`)
--   ALTER TABLE bank_accounts DROP COLUMN penny_validation_id, DROP COLUMN penny_name_result;
--   DELETE FROM kyc_doc_type_roles WHERE doc_type_code = 'aadhaar' AND role_code IN ('pashupalak','dairy_farmer');
--   DROP FUNCTION ekyc_session_context_for_provider_ref(varchar, varchar);
--   DROP INDEX uq_ekyc_session_open, uq_ekyc_session_provider_ref;
--   ALTER TABLE ekyc_sessions DROP CONSTRAINT ck_ekyc_sessions_status_v2, DROP CONSTRAINT ck_ekyc_sessions_doc_type_v2,
--     DROP CONSTRAINT ck_ekyc_sessions_provider_known, DROP COLUMN flow, DROP COLUMN state_hash, DROP COLUMN redirected_at,
--     DROP COLUMN callback_at, DROP COLUMN cost_paise;  then re-add 0050's two CHECKs and NOT NULL on masked_id / last4
--     and status back to varchar(16); GRANT INSERT, UPDATE, DELETE ON ekyc_sessions TO kv_relay
--     (only if no digilocker/sync row exists).
-- ==================================================================================================================

-- ------------------------------------------------------------------------------------------------------------------
-- 255.1  THE eKYC SESSION, DIGILOCKER-SHAPED (redirect → callback HINT → the server's own fetch)
-- ------------------------------------------------------------------------------------------------------------------
ALTER TABLE ekyc_sessions ADD COLUMN IF NOT EXISTS flow varchar(12) NOT NULL DEFAULT 'otp';
ALTER TABLE ekyc_sessions ADD COLUMN IF NOT EXISTS state_hash bytea;
ALTER TABLE ekyc_sessions ADD COLUMN IF NOT EXISTS redirected_at timestamptz;
ALTER TABLE ekyc_sessions ADD COLUMN IF NOT EXISTS callback_at timestamptz;
ALTER TABLE ekyc_sessions ADD COLUMN IF NOT EXISTS cost_paise bigint;
ALTER TABLE ekyc_sessions ALTER COLUMN masked_id DROP NOT NULL;
ALTER TABLE ekyc_sessions ALTER COLUMN last4 DROP NOT NULL;
-- 0050's varchar(16) cannot hold `callback_received` (17): widened (a widening varchar change rewrites nothing).
ALTER TABLE ekyc_sessions ALTER COLUMN status TYPE varchar(20);

-- 0050's inline CHECKs (status, doc_type) are replaced by named ones — found by their definition, whatever PG named them.
DO $$
DECLARE c record;
BEGIN
  FOR c IN SELECT conname FROM pg_constraint
            WHERE conrelid = 'ekyc_sessions'::regclass AND contype = 'c'
              AND conname NOT IN ('ck_ekyc_sessions_consent_required', 'ck_ekyc_sessions_provider_named')
              AND (pg_get_constraintdef(oid) LIKE '%status%' OR pg_get_constraintdef(oid) LIKE '%doc_type%') LOOP
    EXECUTE format('ALTER TABLE ekyc_sessions DROP CONSTRAINT %I', c.conname);
  END LOOP;
END $$;
ALTER TABLE ekyc_sessions DROP CONSTRAINT IF EXISTS ck_ekyc_sessions_status_v2;
ALTER TABLE ekyc_sessions ADD CONSTRAINT ck_ekyc_sessions_status_v2
  CHECK (status IN ('pending', 'created', 'redirected', 'callback_received', 'verified', 'failed', 'expired'));
ALTER TABLE ekyc_sessions DROP CONSTRAINT IF EXISTS ck_ekyc_sessions_doc_type_v2;
ALTER TABLE ekyc_sessions ADD CONSTRAINT ck_ekyc_sessions_doc_type_v2 CHECK (doc_type IN ('aadhaar', 'pan', 'gstin'));
ALTER TABLE ekyc_sessions DROP CONSTRAINT IF EXISTS ck_ekyc_sessions_flow;
ALTER TABLE ekyc_sessions ADD CONSTRAINT ck_ekyc_sessions_flow CHECK (flow IN ('otp', 'digilocker', 'sync')
  -- a DigiLocker session is an Aadhaar session and carries the hash of its redirect nonce; an older OTP row is pending/terminal only
  AND (flow <> 'digilocker' OR (doc_type = 'aadhaar' AND state_hash IS NOT NULL))
  AND (flow = 'otp' OR status <> 'pending'));
-- a stored "last four" is four characters, never more (an Aadhaar's last 4 digits, a PAN's / GSTIN's last 4 characters)
ALTER TABLE ekyc_sessions DROP CONSTRAINT IF EXISTS ck_ekyc_sessions_last4_shape;
ALTER TABLE ekyc_sessions ADD CONSTRAINT ck_ekyc_sessions_last4_shape CHECK (last4 IS NULL OR last4 ~ '^[0-9A-Z]{4}$') NOT VALID;
-- the providers this build knows by name (sandbox / fake: dev and test only — production boot refuses them; karza / digio: their
-- adapters await the vendor contract). NOT VALID: earlier rows are kept as they are.
ALTER TABLE ekyc_sessions DROP CONSTRAINT IF EXISTS ck_ekyc_sessions_provider_known;
ALTER TABLE ekyc_sessions ADD CONSTRAINT ck_ekyc_sessions_provider_known CHECK (provider_code IN ('sandbox', 'fake', 'karza', 'digio')) NOT VALID;
COMMENT ON COLUMN ekyc_sessions.flow IS
  'PC-56 KYC-1b (0255): otp = the KYC-1a Aadhaar-OTP sessions (retired: no Aadhaar number or OTP goes through us, D-6); digilocker = redirect → callback hint → the server''s own fetch; sync = a PAN / GSTIN check answered in one call.';
COMMENT ON COLUMN ekyc_sessions.state_hash IS
  'PC-56 KYC-1b (0255): sha256 of the redirect nonce handed to the vendor. The nonce itself is never stored.';

-- money-signal sweep (ledger-privilege-boundary): no relay-run writer exists; not partitioned, so the parent REVOKE is complete.
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON ekyc_sessions FROM kv_relay;

CREATE UNIQUE INDEX IF NOT EXISTS uq_ekyc_session_open ON ekyc_sessions (tenant_id, user_id, doc_type)
  WHERE status IN ('created', 'redirected', 'callback_received');
CREATE UNIQUE INDEX IF NOT EXISTS uq_ekyc_session_provider_ref ON ekyc_sessions (provider_code, provider_ref) WHERE flow = 'digilocker';

-- The callback is UNAUTHENTICATED and does not know the tenant: the ONE cross-tenant question it may ask is "whose session is this
-- vendor reference?". It returns the tenant and the session id — no person, no name, no status — and nothing when none or several match.
CREATE OR REPLACE FUNCTION ekyc_session_context_for_provider_ref(p_provider varchar, p_ref varchar)
RETURNS TABLE (tenant_id uuid, session_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  WITH hits AS (
    SELECT s.tenant_id, s.id FROM ekyc_sessions s
     WHERE s.provider_code = p_provider AND s.provider_ref = p_ref AND s.flow = 'digilocker' AND s.deleted_at IS NULL
       AND p_ref IS NOT NULL AND length(p_ref) BETWEEN 1 AND 160
     LIMIT 2
  )
  SELECT h.tenant_id, h.id FROM hits h WHERE (SELECT count(*) FROM hits) = 1
$$;
REVOKE ALL ON FUNCTION ekyc_session_context_for_provider_ref(varchar, varchar) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ekyc_session_context_for_provider_ref(varchar, varchar) TO kv_app;
COMMENT ON FUNCTION ekyc_session_context_for_provider_ref(varchar, varchar) IS
  'PC-56 KYC-1b (0255): the identity callback''s one lookup — (provider, vendor session ref) → (tenant, session id). Definer rights because the unauthenticated callback does not know the tenant. The callback is a HINT: the caller then fetches the result from the vendor itself, under the tenant''s RLS.';

-- ------------------------------------------------------------------------------------------------------------------
-- 255.2  D-15 · PASHUPALAK AND DAIRY FARMER: IDENTITY AND LAND (the farmer rule, 0254.6)
-- ------------------------------------------------------------------------------------------------------------------
INSERT INTO kyc_doc_type_roles (doc_type_code, role_code, rationale, evidence_group) VALUES
  ('aadhaar', 'pashupalak',   'PC-56 KYC-1b (founder D-15): a livestock keeper receives money like a farmer — identity AND holding record; the identity half.', 2),
  ('aadhaar', 'dairy_farmer', 'PC-56 KYC-1b (founder D-15): a dairy member receives money like a farmer — identity AND holding record; the identity half.', 2)
ON CONFLICT (doc_type_code, role_code) DO NOTHING;

DO $$
DECLARE n int;
BEGIN
  SELECT count(*) INTO n FROM user_tenant_roles utr JOIN roles r ON r.id = utr.role_id
   WHERE r.code IN ('pashupalak', 'dairy_farmer') AND utr.kyc_status = 'verified' AND utr.deleted_at IS NULL
     AND kyc_role_effective_status(utr.tenant_id, utr.user_id, r.code, 'verified') <> 'verified';
  RAISE NOTICE '0255 (KYC-1b, D-15): % pashupalak / dairy_farmer role(s) recorded verified on a holding record without identity evidence now read pending/expired at the settlement gate — recorded status NOT rewritten', n;
END $$;

-- ------------------------------------------------------------------------------------------------------------------
-- 255.3  THE BANK ACCOUNT'S NAME RESULT, AND THE RULE UNDER EVERY PAYOUT GATE
-- ------------------------------------------------------------------------------------------------------------------
ALTER TABLE bank_accounts ADD COLUMN IF NOT EXISTS penny_name_result varchar(20);
ALTER TABLE bank_accounts ADD COLUMN IF NOT EXISTS penny_validation_id uuid;
ALTER TABLE bank_accounts DROP CONSTRAINT IF EXISTS ck_bank_accounts_penny_name_result;
ALTER TABLE bank_accounts ADD CONSTRAINT ck_bank_accounts_penny_name_result
  CHECK (penny_name_result IS NULL OR penny_name_result IN ('match', 'mismatch', 'manual_approved', 'manual_rejected'));
COMMENT ON COLUMN bank_accounts.penny_name_result IS
  'PC-56 KYC-1b (0255, founder D-13): the name rule''s verdict on the ₹1 check — match (normalised token sets agree), mismatch (a second person decides), manual_approved / manual_rejected (that person''s decision). The bank''s registered name itself is never stored.';

DO $$
DECLARE n int;
BEGIN
  SELECT count(*) INTO n FROM bank_accounts WHERE penny_verified_at IS NOT NULL AND deleted_at IS NULL;
  RAISE NOTICE '0255 (KYC-1b): % bank account(s) carry penny_verified_at with no name result (no writer existed before KYC-1b) — kept, NOT rewritten; they read NOT verified at every payout gate (kv_bank_account_verified)', n;
END $$;

-- THE GATE, ONCE. Every payout reader calls this — never its own copy of the rule.
CREATE OR REPLACE FUNCTION kv_bank_account_verified(p_penny_verified_at timestamptz, p_name_result text) RETURNS boolean
LANGUAGE sql IMMUTABLE AS $$
  SELECT p_penny_verified_at IS NOT NULL AND COALESCE(p_name_result IN ('match', 'manual_approved'), false)
$$;
GRANT EXECUTE ON FUNCTION kv_bank_account_verified(timestamptz, text) TO PUBLIC;
COMMENT ON FUNCTION kv_bank_account_verified(timestamptz, text) IS
  'PC-56 KYC-1b (0255, E-4): a bank account may receive money = the ₹1 check landed (penny_verified_at) AND the name rule passed (match, or a second person''s manual approval of a mismatch). The ONE reading of the payout gates: batch pre-flight, loan disbursement, co-op payouts, go-live "payouts", the admin pre-flight.';

-- Underneath: `penny_verified_at` is never INTRODUCED without a passing name result. Clearing a row (DPDP erasure) always passes.
CREATE OR REPLACE FUNCTION trg_bank_accounts_penny_rule() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.penny_verified_at IS NOT NULL
     AND (TG_OP = 'INSERT' OR OLD.penny_verified_at IS NULL OR NEW.penny_name_result IS DISTINCT FROM OLD.penny_name_result)
     AND NOT COALESCE(NEW.penny_name_result IN ('match', 'manual_approved'), false) THEN
    RAISE EXCEPTION 'bank_accounts %: penny_verified_at needs a passing name result (match or a second person''s approval) — BANK_PENNY_WITHOUT_NAME_MATCH — PC-56 KYC-1b D-13', NEW.id
      USING ERRCODE = 'check_violation';
  END IF;
  -- lead QA (KYC-1b): a PASSING result must rest on this account's own ₹1 check in the matching state — 'match' on a check the vendor
  -- verified, 'manual_approved' on a check a second person approved (that rule lives on bank_account_validations). No passing result can
  -- be written onto bank_accounts by itself, so the second-person rule cannot be stepped around at this table.
  IF NEW.penny_name_result IN ('match', 'manual_approved')
     AND (TG_OP = 'INSERT' OR NEW.penny_name_result IS DISTINCT FROM OLD.penny_name_result OR NEW.penny_validation_id IS DISTINCT FROM OLD.penny_validation_id)
     AND NOT EXISTS (SELECT 1 FROM bank_account_validations v
                      WHERE v.id = NEW.penny_validation_id AND v.bank_account_id = NEW.id
                        AND v.status = CASE NEW.penny_name_result WHEN 'match' THEN 'verified' ELSE 'manual_approved' END) THEN
    RAISE EXCEPTION 'bank_accounts %: a passing name result needs this account''s own ₹1 check in the matching state (BANK_RESULT_WITHOUT_CHECK) — PC-56 KYC-1b', NEW.id
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_bank_accounts_penny_rule ON bank_accounts;
CREATE TRIGGER trg_bank_accounts_penny_rule BEFORE INSERT OR UPDATE OF penny_verified_at, penny_name_result, penny_validation_id ON bank_accounts
  FOR EACH ROW EXECUTE FUNCTION trg_bank_accounts_penny_rule();

-- ------------------------------------------------------------------------------------------------------------------
-- 255.4  THE ₹1 CHECK'S LEDGER — one row per (bank account, budget day); no registered name, anywhere
-- ------------------------------------------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS bank_account_validations (
  id               uuid PRIMARY KEY DEFAULT uuid_generate_v7(),
  tenant_id        uuid NOT NULL REFERENCES tenants(id),
  bank_account_id  uuid NOT NULL REFERENCES bank_accounts(id),
  user_id          uuid REFERENCES users(id),                 -- the account's owner (the person whose name is matched)
  requested_by     uuid NOT NULL,                             -- who added the account / asked for the check
  provider_code    varchar(30) NOT NULL CHECK (provider_code IN ('razorpayx', 'sandbox')),
  provider_ref     varchar(60),                               -- the vendor's `fav_…` id, once it answered
  budget_day       date NOT NULL,                             -- IST: our idempotency key with the account
  status           varchar(20) NOT NULL DEFAULT 'requested'
                   CHECK (status IN ('requested', 'created', 'verified', 'name_mismatch', 'failed', 'invalid', 'manual_approved', 'manual_rejected')),
  account_status   varchar(10) CHECK (account_status IS NULL OR account_status IN ('active', 'invalid')),
  name_match       boolean,                                   -- OUR rule's verdict (D-13)
  name_match_score smallint CHECK (name_match_score IS NULL OR name_match_score BETWEEN 0 AND 100),   -- the vendor's, RECORDED only
  name_rule        varchar(30),                               -- which rule decided (the setting's value at the time)
  utr              varchar(60),                               -- the deposit's bank reference
  failure_reason   varchar(80),
  amount_paise     bigint NOT NULL CHECK (amount_paise > 0),  -- the ₹1 deposited
  cost_paise       bigint CHECK (cost_paise IS NULL OR cost_paise >= 0),   -- what the check was counted at against the cap
  reviewed_by      uuid,
  reviewed_at      timestamptz,
  review_note      varchar(500),
  completed_at     timestamptz,
  version          integer NOT NULL DEFAULT 0,
  CONSTRAINT uq_bav_account_day UNIQUE (bank_account_id, budget_day),
  CONSTRAINT ck_bav_review_complete CHECK ((status IN ('manual_approved', 'manual_rejected')) = (reviewed_by IS NOT NULL AND reviewed_at IS NOT NULL))
);
CALL add_std_columns('bank_account_validations');
CREATE UNIQUE INDEX IF NOT EXISTS uq_bav_provider_ref ON bank_account_validations (provider_code, provider_ref) WHERE provider_ref IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_bav_open ON bank_account_validations (tenant_id, status, created_at) WHERE status IN ('requested', 'created', 'name_mismatch');
COMMENT ON TABLE bank_account_validations IS
  'PC-56 KYC-1b (0255, founder D-3/D-13/D-14): the ₹1 bank-account check (RazorpayX Fund Account Validation), one row per bank account per IST budget day (our own idempotency key). The bank''s registered name is compared in memory and NEVER stored — not raw, not hashed.';

ALTER TABLE bank_accounts DROP CONSTRAINT IF EXISTS fk_bank_accounts_penny_validation;
ALTER TABLE bank_accounts ADD CONSTRAINT fk_bank_accounts_penny_validation FOREIGN KEY (penny_validation_id) REFERENCES bank_account_validations(id);

-- The state machine underneath the service (domain/bank-validation.state.ts says the same), and the second-person rule.
CREATE OR REPLACE FUNCTION trg_bank_account_validations_rules() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE ok boolean;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status NOT IN ('requested', 'created', 'failed') THEN
      RAISE EXCEPTION 'bank_account_validations: a check is born requested / created / failed, never %', NEW.status USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status THEN
    ok := CASE OLD.status
      WHEN 'requested'     THEN NEW.status IN ('created', 'failed')
      WHEN 'created'       THEN NEW.status IN ('verified', 'name_mismatch', 'failed', 'invalid')
      WHEN 'name_mismatch' THEN NEW.status IN ('manual_approved', 'manual_rejected')
      ELSE false END;
    IF NOT ok THEN
      RAISE EXCEPTION 'bank_account_validations %: % → % is not a move of the ₹1 check (BANK_VALIDATION_ILLEGAL_TRANSITION)', OLD.id, OLD.status, NEW.status
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  IF NEW.reviewed_by IS NOT NULL AND (NEW.reviewed_by = NEW.user_id OR NEW.reviewed_by = NEW.requested_by) THEN
    RAISE EXCEPTION 'bank_account_validations %: a name mismatch is decided by a SECOND person — not the account''s owner, not who added it (BANK_REVIEW_SECOND_PERSON) — PC-56 KYC-1b D-13', OLD.id
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_bank_account_validations_rules ON bank_account_validations;
CREATE TRIGGER trg_bank_account_validations_rules BEFORE INSERT OR UPDATE ON bank_account_validations
  FOR EACH ROW EXECUTE FUNCTION trg_bank_account_validations_rules();

ALTER TABLE bank_account_validations ENABLE ROW LEVEL SECURITY;
ALTER TABLE bank_account_validations FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS bav_read ON bank_account_validations;
DROP POLICY IF EXISTS bav_insert_own ON bank_account_validations;
DROP POLICY IF EXISTS bav_update_own ON bank_account_validations;
DROP POLICY IF EXISTS bav_admin_realm ON bank_account_validations;
CREATE POLICY bav_read ON bank_account_validations FOR SELECT USING (tenant_id = current_tenant_id());
CREATE POLICY bav_insert_own ON bank_account_validations FOR INSERT WITH CHECK (tenant_id = current_tenant_id());
CREATE POLICY bav_update_own ON bank_account_validations FOR UPDATE USING (tenant_id = current_tenant_id()) WITH CHECK (tenant_id = current_tenant_id());
CREATE POLICY bav_admin_realm ON bank_account_validations FOR SELECT TO kv_admin USING (true);
-- 0014 / 0018's default privileges would hand every role everything: start from nothing
REVOKE ALL ON bank_account_validations FROM PUBLIC, kv_app, kv_relay, kv_readonly, kv_admin;
GRANT SELECT, INSERT, UPDATE ON bank_account_validations TO kv_app;
GRANT SELECT ON bank_account_validations TO kv_readonly, kv_admin;

-- The signed webhook knows only the vendor's `fav_…` id: the tenant comes from OUR row (HOTFIX-4's rule), never from `notes`.
CREATE OR REPLACE FUNCTION bank_validation_context_for_provider_ref(p_provider varchar, p_ref varchar)
RETURNS TABLE (tenant_id uuid, validation_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  WITH hits AS (
    SELECT v.tenant_id, v.id FROM bank_account_validations v
     WHERE v.provider_code = p_provider AND v.provider_ref = p_ref AND v.deleted_at IS NULL
       AND p_ref IS NOT NULL AND length(p_ref) BETWEEN 1 AND 60
     LIMIT 2
  )
  SELECT h.tenant_id, h.id FROM hits h WHERE (SELECT count(*) FROM hits) = 1
$$;
REVOKE ALL ON FUNCTION bank_validation_context_for_provider_ref(varchar, varchar) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION bank_validation_context_for_provider_ref(varchar, varchar) TO kv_app;
COMMENT ON FUNCTION bank_validation_context_for_provider_ref(varchar, varchar) IS
  'PC-56 KYC-1b (0255): the ₹1-check webhook''s one lookup — (provider, fav id) → (tenant, validation id). No account, person or name.';

-- ------------------------------------------------------------------------------------------------------------------
-- 255.5  SETTINGS (data, not code)
-- ------------------------------------------------------------------------------------------------------------------
INSERT INTO setting_definitions (key, value_type, scope, risk_class, default_value, description) VALUES
  ('kyc.bank_validation.deposit_paise', 'int', 'platform', 'money_path', '100',
   'PC-56 KYC-1b (0255, founder D-14): the amount deposited into the member''s account by the ₹1 check, in paise — 100, the amount RazorpayX documents. What the check COSTS the platform (deposit + fees per contract) is kyc.price_paise.bank_validation (NULL ⇒ refused kyc_price_unset).'),
  ('kyc.bank_name_match_rule', 'string', 'platform', 'money_path', '"exact_token_set"',
   'PC-56 KYC-1b (0255, founder D-13): how the bank''s registered name is compared with the KYC name. exact_token_set (default, conservative): the normalised token sets are equal. initials_allowed: a single-letter token may stand for a word with that initial. Any other value is read as exact_token_set. A mismatch is decided by a second person; the vendor''s score is recorded, never trusted alone.'),
  ('kyc.bank_validation.poll_after_minutes', 'int', 'platform', 'ordinary', '30',
   'PC-56 KYC-1b (0255): a ₹1 check still `created` after this many minutes (no webhook arrived) is fetched by id by the poll job.')
ON CONFLICT (key) DO NOTHING;
