-- ==================================================================================================================
-- MIGRATION 0256 — PC-56 KYC-1c · ERASED MEANS GONE, ORGANISATIONS CERTIFIED BY THE PLATFORM, THE FULL GSTIN
-- (closes the KYC follow-ups and two DPDP-1 open items: stored files were never deleted from storage, and the payout provider's
-- copy of an erased person's bank account was never deactivated).
-- Runner: db/scripts/migrate.js wraps this file in ONE transaction and records it in schema_migrations.
-- NEVER edit an applied migration — add a new numbered one. (0001–0255 are applied; nothing here edits them. 256.3 RE-CREATES
-- 0245's executor and 0180's document guard by asserted text injection — the 0245 §245.4 pattern — so a drifted body fails this file.)
-- Touches NO wallet / ledger table and moves no money. Listed for the founder's review anyway: 256.3 changes what an erasure does at
-- the payout provider, and 256.6 changes WHO can make an organisation "verified" (the go-live payouts step reads it).
-- ==================================================================================================================
--
-- FOUNDER DOORS (2026-12-05, lead-applied under his standing mandate; each is his to confirm or reopen):
--   D-17 erased files are really deleted from storage (kill-switch `media_storage_purge`, OFF — until it is ON an erasure is INCOMPLETE
--        for files: they are soft-deleted and never presigned again, but the objects still exist) ·
--   D-18 the payout provider forgets an erased person: their RazorpayX FUND ACCOUNT(S) are deactivated through the documented call
--        (PATCH /v1/fund_accounts/:id {"active": false}); the RazorpayX CONTACT is NOT deactivated — RazorpayX documents no such field —
--        and that is recorded by name (`contact_deactivation_undocumented`) ·
--   D-10 platform operators certify organisations (two different operators; the organisation's own staff never) ·
--   D-8  the full GSTIN of a business buyer is stored (a public business identifier — kept out of logs), check-digit validated, and
--        printed on the tax invoice · D-9 duplicate detection and KYC retention are NOT built (lawyer items).
--
-- WHAT IS TRUE AFTER THIS FILE:
--   256.1  Flag `media_storage_purge` (OFF, Law 10). The worker's `media-storage-purge` job reads it every tick; OFF = nothing is deleted
--          and the job says so by name (a gauge and a log line), never silently.
--   256.2  `media_assets` gains the purge's own bookkeeping (`storage_purged_at`, attempts, next attempt, the last error CODE — never a key
--          or a message body). A file can be queued for storage deletion only once it is soft-deleted (CHECK), and only a queued file can
--          be marked purged (CHECK) — so the job's query is not the only thing standing between a live file and a DELETE.
--          `media_storage_purge_evidence`: one row per deleted storage object (original / thumbnail) — the sha256 of the key (never the
--          key, never the content), the outcome (deleted | already_absent), how many stored versions were removed, when. A trigger refuses
--          UPDATE, DELETE and TRUNCATE on it, so it is append-only in the database, not just by grants. kv_relay (the worker) may SELECT
--          and INSERT; nobody else writes.
--          THE LEGACY AADHAAR CARD IMAGES 0254 COUNTED (D-6: Aadhaar images are refused) are soft-deleted and queued here with reason
--          `kyc_aadhaar_image`; the count is a NOTICE. The document rows stay (the desk's decision history); their image is gone.
--   256.3  The erasure executor (0245) is re-created with six asserted text changes:
--            • before the bank account's vault reference is destroyed, each RazorpayX fund account (`fa_…`) of the person is QUEUED in
--              `payout_provider_erasures` (the api's payout-provider-forget job deactivates it at RazorpayX — a network call never runs in
--              the relay transaction);
--            • the bank_accounts evidence note says that, and names the contact refusal;
--            • the media_assets evidence note and the summary's `storagePurge` say the files are QUEUED for the media-storage-purge job
--              (behind `media_storage_purge`) instead of "no purge path exists";
--            • business_kyc_profiles.gstin (256.5) is cleared with the mask.
--          `dsr_erasure_actions.action` gains `deactivated` and `refused`. `payout_provider_erasures`: one row per (request, bank account);
--          the provider reference is held only while pending and CLEARED when resolved (its sha256 stays as evidence); statuses
--          pending → deactivated | already_gone | provider_refused (a trigger refuses any other move). `kv_payout_forget_close(request)`
--          (SECURITY DEFINER, EXECUTE kv_relay only) writes the two evidence rows once every account of the request is resolved:
--          `razorpayx_fund_accounts` (deactivated, or refused if RazorpayX refused one) and `razorpayx_contacts`
--          (refused · contact_deactivation_undocumented). No new table privilege on dsr_erasure_actions for anybody.
--   256.4  `kv_gstin_valid(text)` — the GSTN mod-36 check character, the same algorithm as apps/api identity/domain/gstin.ts.
--   256.5  `business_kyc_profiles.gstin` — the FULL GSTIN of a business buyer (CHECK: issued shape + check character; and the mask is held
--          alongside it). Organisations already hold theirs in `tenants.gstin`, check-digit validated by the tenancy service
--          (TENANT-4d-3, tax_identity_formats) — not changed here.
--   256.6  THE PLATFORM'S ORGANISATION DESK (D-10). `kyc_documents.platform_*`: an operator REQUESTS a decision on an organisation's
--          pending document (verify, or reject with a coded reason); a DIFFERENT operator APPROVES it, which moves the document. The
--          operators are admin-realm subjects (0118: no FK to users), so `reviewed_by` stays NULL and `platform_decided_by` names the
--          checker. CHECKs: the request's shape, organisation documents only, a reject says why, decider ≠ requester. A trigger: the
--          platform fields move only while the document is pending, the decision is exactly what was requested, and a document is decided
--          either by the tenant desk (reviewed_by) or by the platform (platform_decided_by), never both. 0180's guard is re-created with
--          one changed clause (a desk decision names its reviewer — OR the platform's checker). `kyc_document_decisions` gains
--          `decided_by_admin` and `via = 'platform'` (reveal, verify, reject), CHECKs widened accordingly.
--          GRANTS (REVOKE first): kv_admin on kyc_documents = SELECT + UPDATE of exactly the decision columns (it held ALL before);
--          kv_admin on kyc_document_decisions = SELECT + INSERT of the decision columns; SELECT on the three registry tables the
--          organisation-status read needs. Two organisation reject reasons join `kyc_decision_reason`.
--
-- NOT BUILT HERE (named): duplicate-identity detection and KYC record retention (D-9, lawyer items); deactivating the RazorpayX CONTACT
-- (undocumented — refused by name); anything at the identity vendor (no vendor contract yet, KYC-1b).
--
-- REVERSAL (hand-run, in this order; an executed purge or deactivation is irreversible by design):
--   re-create kv_dsr_erasure_execute and trg_kyc_documents_guard from 0245 / 0180 (their bodies are in those files);
--   DROP TRIGGER trg_kyc_documents_platform_review ON kyc_documents; DROP FUNCTION trg_kyc_documents_platform_review();
--   ALTER TABLE kyc_documents DROP CONSTRAINT ck_kyc_platform_request_shape, DROP CONSTRAINT ck_kyc_platform_act,
--     DROP CONSTRAINT ck_kyc_platform_only_org, DROP CONSTRAINT ck_kyc_platform_reject_says_why, DROP CONSTRAINT ck_kyc_platform_two_people,
--     DROP COLUMN platform_requested_by, DROP COLUMN platform_requested_at, DROP COLUMN platform_requested_act,
--     DROP COLUMN platform_request_reason_code, DROP COLUMN platform_request_note, DROP COLUMN platform_decided_by;
--   restore 0180's four kyc_document_decisions CHECKs; ALTER TABLE kyc_document_decisions DROP COLUMN decided_by_admin;
--   GRANT ALL ON kyc_documents TO kv_admin; REVOKE ALL ON kyc_document_decisions FROM kv_admin;
--   ALTER TABLE business_kyc_profiles DROP COLUMN gstin; DROP FUNCTION kv_gstin_valid(text);
--   DROP FUNCTION kv_payout_forget_close(uuid); DROP TABLE payout_provider_erasures; DROP FUNCTION trg_payout_provider_erasures_moves();
--   restore dsr_erasure_actions_action_check without 'deactivated', 'refused' (only once no row holds them);
--   DROP TABLE media_storage_purge_evidence; DROP FUNCTION trg_media_storage_purge_evidence_append_only();
--   ALTER TABLE media_assets DROP CONSTRAINT ck_media_purge_only_deleted, DROP CONSTRAINT ck_media_purged_was_requested,
--     DROP CONSTRAINT ck_media_purge_attempts_nonneg, DROP COLUMN storage_purged_at, DROP COLUMN storage_purge_attempts,
--     DROP COLUMN storage_purge_next_at, DROP COLUMN storage_purge_last_error;   (the Aadhaar images queued in 256.2 stay soft-deleted)
--   DELETE FROM lookup_values WHERE type_code = 'kyc_decision_reason' AND tenant_id IS NULL AND code IN ('registration_unverifiable','gstin_not_matching');
--   DELETE FROM feature_flags WHERE key = 'media_storage_purge';
-- ==================================================================================================================

-- ------------------------------------------------------------------------------------------------------------------
-- 256.1  THE KILL-SWITCH (OFF — Law 10; the founder switches it)
-- ------------------------------------------------------------------------------------------------------------------
INSERT INTO feature_flags (key, description, is_enabled, rollout_pct, rules) VALUES
  ('media_storage_purge',
   'PC-56 KYC-1c (founder D-17, Law 10): the worker job that DELETES erased files from storage (every version of the object and its thumbnail) and records evidence per object. Platform-wide: it runs only when ON for everyone (a partial rollout or tenant targeting reads as OFF). OFF = nothing is deleted and the job says so by name — WHILE IT IS OFF AN ERASURE IS INCOMPLETE FOR FILES (soft-deleted, never presigned again, but still stored). Seed core/0009 carries the same row.',
   false, 100, '{}')
ON CONFLICT (key) DO NOTHING;

-- ------------------------------------------------------------------------------------------------------------------
-- 256.2  THE PURGE'S BOOKKEEPING, ITS EVIDENCE, AND THE LEGACY AADHAAR IMAGES
-- ------------------------------------------------------------------------------------------------------------------
ALTER TABLE media_assets
  ADD COLUMN IF NOT EXISTS storage_purged_at        timestamptz,
  ADD COLUMN IF NOT EXISTS storage_purge_attempts   integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS storage_purge_next_at    timestamptz,
  ADD COLUMN IF NOT EXISTS storage_purge_last_error varchar(40);
ALTER TABLE media_assets ADD CONSTRAINT ck_media_purge_only_deleted CHECK (storage_purge_requested_at IS NULL OR deleted_at IS NOT NULL);
ALTER TABLE media_assets ADD CONSTRAINT ck_media_purged_was_requested CHECK (storage_purged_at IS NULL OR storage_purge_requested_at IS NOT NULL);
ALTER TABLE media_assets ADD CONSTRAINT ck_media_purge_attempts_nonneg CHECK (storage_purge_attempts >= 0);
CREATE INDEX IF NOT EXISTS idx_media_storage_purge_due ON media_assets (storage_purge_next_at NULLS FIRST, storage_purge_requested_at)
  WHERE storage_purge_requested_at IS NOT NULL AND storage_purged_at IS NULL;
COMMENT ON COLUMN media_assets.storage_purge_requested_at IS
  'PC-56 DPDP-1 (0245) / KYC-1c (0256): the object at s3_key (and thumb_s3_key) must be DELETED from storage — reason in storage_purge_reason '
  '(dsr_erasure, kyc_aadhaar_image). The row is soft-deleted (CHECK ck_media_purge_only_deleted) and never presigned again. The worker job '
  'media-storage-purge deletes every stored version while flag media_storage_purge is ON, then sets storage_purged_at; evidence per object in '
  'media_storage_purge_evidence.';
COMMENT ON COLUMN media_assets.storage_purged_at IS 'PC-56 KYC-1c (0256): when the storage objects of this file were deleted (every version). NULL = not yet.';
COMMENT ON COLUMN media_assets.storage_purge_last_error IS 'PC-56 KYC-1c (0256): the last purge failure as a CODE (http_503, timeout, network…) — never a key or a response body.';

CREATE TABLE media_storage_purge_evidence (
  id               uuid PRIMARY KEY DEFAULT uuid_generate_v7(),
  media_asset_id   uuid NOT NULL REFERENCES media_assets(id),
  object_role      varchar(12) NOT NULL CONSTRAINT ck_mspe_role CHECK (object_role IN ('original', 'thumbnail')),
  key_sha256       char(64) NOT NULL CONSTRAINT ck_mspe_key_hash CHECK (key_sha256 ~ '^[0-9a-f]{64}$'),
  purge_reason     varchar(40) NOT NULL,
  outcome          varchar(16) NOT NULL CONSTRAINT ck_mspe_outcome CHECK (outcome IN ('deleted', 'already_absent')),
  versions_deleted integer NOT NULL DEFAULT 0 CONSTRAINT ck_mspe_versions CHECK (versions_deleted >= 0),
  deleted_at       timestamptz NOT NULL,
  executed_by      varchar(40) NOT NULL DEFAULT 'worker:media-storage-purge',
  created_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_mspe_object UNIQUE (media_asset_id, object_role),
  CONSTRAINT ck_mspe_absent_deleted_nothing CHECK (outcome <> 'already_absent' OR versions_deleted = 0)
);
CREATE INDEX idx_mspe_deleted_at ON media_storage_purge_evidence (deleted_at DESC);
COMMENT ON TABLE media_storage_purge_evidence IS
  'PC-56 KYC-1c (0256, D-17): one row per storage object the media-storage-purge job deleted — the sha256 of the object key (never the key, '
  'never the content), the outcome (deleted | already_absent — an object already gone is success), how many stored versions were removed, '
  'when. Append-only: trg_mspe_append_only refuses UPDATE, DELETE and TRUNCATE.';

CREATE OR REPLACE FUNCTION trg_media_storage_purge_evidence_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'media_storage_purge_evidence: evidence rows are never changed or removed (%) — PC-56 KYC-1c', TG_OP USING ERRCODE = 'check_violation';
END $$;
CREATE TRIGGER trg_mspe_append_only BEFORE UPDATE OR DELETE ON media_storage_purge_evidence
  FOR EACH ROW EXECUTE FUNCTION trg_media_storage_purge_evidence_append_only();
CREATE TRIGGER trg_mspe_no_truncate BEFORE TRUNCATE ON media_storage_purge_evidence
  FOR EACH STATEMENT EXECUTE FUNCTION trg_media_storage_purge_evidence_append_only();

REVOKE ALL ON media_storage_purge_evidence FROM PUBLIC, kv_app, kv_relay, kv_readonly, kv_admin;
GRANT SELECT, INSERT ON media_storage_purge_evidence TO kv_relay;
GRANT SELECT ON media_storage_purge_evidence TO kv_readonly, kv_admin;

-- D-6 / D-17: the Aadhaar card images stored before 0254 refused them. Queued, never rewritten otherwise; counted.
DO $$
DECLARE n bigint;
BEGIN
  UPDATE media_assets m
     SET deleted_at = coalesce(m.deleted_at, now()),
         storage_purge_requested_at = now(),
         storage_purge_reason = 'kyc_aadhaar_image'
   WHERE m.storage_purge_requested_at IS NULL
     AND m.id IN (SELECT k.media_id FROM kyc_documents k WHERE k.doc_type_code = 'aadhaar' AND k.media_id IS NOT NULL);
  GET DIAGNOSTICS n = ROW_COUNT;
  RAISE NOTICE '0256 (D-6/D-17): % stored Aadhaar card image(s) soft-deleted and queued for storage deletion (reason kyc_aadhaar_image)', n;
END $$;

-- ------------------------------------------------------------------------------------------------------------------
-- 256.3 (first: the executor writes them)  THE PAYOUT PROVIDER'S QUEUE, THE EVIDENCE VOCABULARY
-- ------------------------------------------------------------------------------------------------------------------
ALTER TABLE dsr_erasure_actions DROP CONSTRAINT IF EXISTS dsr_erasure_actions_action_check;
ALTER TABLE dsr_erasure_actions ADD CONSTRAINT dsr_erasure_actions_action_check
  CHECK (action IN ('deleted', 'anonymised', 'archived', 'blocked_by_law', 'retracted', 'deactivated', 'refused'));
COMMENT ON COLUMN dsr_erasure_actions.action IS
  'deleted | anonymised | archived | blocked_by_law | retracted (0107) | deactivated — done at a provider, which keeps a record we cannot delete | '
  'refused — the act was NOT performed, and the note names why (PC-56 KYC-1c, 0256: e.g. contact_deactivation_undocumented).';

CREATE TABLE payout_provider_erasures (
  id                      uuid PRIMARY KEY DEFAULT uuid_generate_v7(),
  request_id              uuid NOT NULL REFERENCES data_subject_requests(id),
  bank_account_id         uuid NOT NULL REFERENCES bank_accounts(id),
  provider_code           varchar(20) NOT NULL CONSTRAINT ck_ppe_provider CHECK (provider_code IN ('razorpayx')),
  -- the provider's fund-account id, held ONLY while the call is owed; cleared when resolved (its sha256 stays)
  fund_account_ref        varchar(64),
  fund_account_ref_sha256 char(64) NOT NULL CONSTRAINT ck_ppe_ref_hash CHECK (fund_account_ref_sha256 ~ '^[0-9a-f]{64}$'),
  status                  varchar(20) NOT NULL DEFAULT 'pending'
                            CONSTRAINT ck_ppe_status CHECK (status IN ('pending', 'deactivated', 'already_gone', 'provider_refused')),
  contact_outcome         varchar(40) NOT NULL DEFAULT 'contact_deactivation_undocumented'
                            CONSTRAINT ck_ppe_contact CHECK (contact_outcome IN ('contact_deactivation_undocumented')),
  attempts                integer NOT NULL DEFAULT 0 CONSTRAINT ck_ppe_attempts CHECK (attempts >= 0),
  next_attempt_at         timestamptz NOT NULL DEFAULT now(),
  last_error              varchar(60),
  resolved_at             timestamptz,
  created_at              timestamptz NOT NULL DEFAULT now(),
  updated_at              timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ck_ppe_ref_only_while_pending CHECK ((status = 'pending') = (fund_account_ref IS NOT NULL)),
  CONSTRAINT ck_ppe_resolved_when CHECK ((status = 'pending') = (resolved_at IS NULL)),
  CONSTRAINT uq_ppe_request_account UNIQUE (request_id, bank_account_id)
);
CREATE INDEX idx_ppe_due ON payout_provider_erasures (next_attempt_at) WHERE status = 'pending';
CREATE INDEX idx_ppe_request ON payout_provider_erasures (request_id);
COMMENT ON TABLE payout_provider_erasures IS
  'PC-56 KYC-1c (0256, D-18): an erased person''s RazorpayX fund accounts, queued by the erasure executor before the vault reference is '
  'destroyed, deactivated by the api job payout-provider-forget (PATCH /v1/fund_accounts/:id {"active": false} — documented). An "is not a '
  'valid id" answer reads already_gone. The CONTACT is not deactivated: contact_deactivation_undocumented. No money is held or moved.';

CREATE OR REPLACE FUNCTION trg_payout_provider_erasures_moves() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.request_id IS DISTINCT FROM OLD.request_id OR NEW.bank_account_id IS DISTINCT FROM OLD.bank_account_id
     OR NEW.provider_code IS DISTINCT FROM OLD.provider_code OR NEW.fund_account_ref_sha256 IS DISTINCT FROM OLD.fund_account_ref_sha256
     OR NEW.contact_outcome IS DISTINCT FROM OLD.contact_outcome OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'payout_provider_erasures %: what is owed and to whom is fixed — PC-56 KYC-1c', OLD.id USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.status <> 'pending' AND (NEW.status IS DISTINCT FROM OLD.status OR NEW.resolved_at IS DISTINCT FROM OLD.resolved_at) THEN
    RAISE EXCEPTION 'payout_provider_erasures %: a resolved deactivation (%) is final — PC-56 KYC-1c', OLD.id, OLD.status USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.status = 'pending' AND NEW.status = 'pending' AND NEW.fund_account_ref IS DISTINCT FROM OLD.fund_account_ref THEN
    RAISE EXCEPTION 'payout_provider_erasures %: the provider reference of a pending deactivation is fixed — PC-56 KYC-1c', OLD.id USING ERRCODE = 'check_violation';
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END $$;
CREATE TRIGGER trg_ppe_moves BEFORE UPDATE ON payout_provider_erasures FOR EACH ROW EXECUTE FUNCTION trg_payout_provider_erasures_moves();

REVOKE ALL ON payout_provider_erasures FROM PUBLIC, kv_app, kv_relay, kv_readonly, kv_admin;
GRANT SELECT ON payout_provider_erasures TO kv_relay, kv_readonly, kv_admin;
GRANT UPDATE (status, fund_account_ref, attempts, next_attempt_at, last_error, resolved_at, updated_at) ON payout_provider_erasures TO kv_relay;

-- The evidence, once every account of a request is resolved. kv_relay gains NO privilege on dsr_erasure_actions: this is the wall.
CREATE OR REPLACE FUNCTION kv_payout_forget_close(p_request uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE n_total int; n_pending int; n_deact int; n_gone int; n_refused int;
BEGIN
  SELECT count(*), count(*) FILTER (WHERE status = 'pending'), count(*) FILTER (WHERE status = 'deactivated'),
         count(*) FILTER (WHERE status = 'already_gone'), count(*) FILTER (WHERE status = 'provider_refused')
    INTO n_total, n_pending, n_deact, n_gone, n_refused
    FROM payout_provider_erasures WHERE request_id = p_request;
  IF n_total = 0 OR n_pending > 0 THEN RETURN false; END IF;
  INSERT INTO dsr_erasure_actions (request_id, data_class, action, rows_affected, legal_basis, executed_by, note) VALUES
    (p_request, 'razorpayx_fund_accounts', CASE WHEN n_refused > 0 THEN 'refused' ELSE 'deactivated' END, n_deact + n_gone, NULL,
     'worker:payout-provider-forget',
     format('RazorpayX fund account(s): %s deactivated (PATCH /v1/fund_accounts/:id {"active": false}), %s already absent at RazorpayX (answered "not a valid id"), %s refused by RazorpayX. RazorpayX keeps its own record of a deactivated account.',
            n_deact, n_gone, n_refused)),
    (p_request, 'razorpayx_contacts', 'refused', n_total, NULL, 'worker:payout-provider-forget',
     'contact_deactivation_undocumented: RazorpayX documents no field or call that deactivates a contact, so the contact (the name it was created with) stays at RazorpayX; its fund account(s) are recorded above.')
  ON CONFLICT (request_id, data_class) WHERE action <> 'retracted' DO NOTHING;
  RETURN true;
END
$$;
REVOKE ALL ON FUNCTION kv_payout_forget_close(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION kv_payout_forget_close(uuid) TO kv_relay;
COMMENT ON FUNCTION kv_payout_forget_close(uuid) IS
  'PC-56 KYC-1c (0256, D-18): when every queued RazorpayX fund account of an erasure request is resolved, writes the two evidence rows '
  '(razorpayx_fund_accounts, razorpayx_contacts — refused: contact_deactivation_undocumented). Idempotent. EXECUTE: kv_relay only.';

-- ------------------------------------------------------------------------------------------------------------------
-- 256.4  THE GSTIN CHECK CHARACTER (GSTN mod-36; identical to apps/api identity/domain/gstin.ts)
-- ------------------------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION kv_gstin_valid(p text) RETURNS boolean LANGUAGE plpgsql IMMUTABLE STRICT AS $$
DECLARE a constant text := '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ'; s int := 0; v int; x int;
BEGIN
  IF p !~ '^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$' THEN RETURN false; END IF;
  FOR i IN 1..14 LOOP
    v := position(substr(p, i, 1) IN a) - 1;
    x := v * (CASE WHEN i % 2 = 1 THEN 1 ELSE 2 END);     -- factor 1, 2, 1, 2 … from the left
    s := s + (x / 36) + (x % 36);
  END LOOP;
  RETURN substr(a, ((36 - (s % 36)) % 36) + 1, 1) = substr(p, 15, 1);
END $$;
COMMENT ON FUNCTION kv_gstin_valid(text) IS 'PC-56 KYC-1c (0256): a GSTIN in the issued shape with a correct mod-36 check character (GSTN scheme).';

-- ------------------------------------------------------------------------------------------------------------------
-- 256.5  THE BUSINESS BUYER'S FULL GSTIN (D-8)
-- ------------------------------------------------------------------------------------------------------------------
ALTER TABLE business_kyc_profiles ADD COLUMN IF NOT EXISTS gstin varchar(15);
ALTER TABLE business_kyc_profiles ADD CONSTRAINT ck_bkp_gstin_valid CHECK (gstin IS NULL OR kv_gstin_valid(gstin));
ALTER TABLE business_kyc_profiles ADD CONSTRAINT ck_bkp_gstin_has_mask CHECK (gstin IS NULL OR gstin_masked IS NOT NULL);
COMMENT ON COLUMN business_kyc_profiles.gstin IS
  'PC-56 KYC-1c (0256, founder D-8): the business buyer''s FULL GSTIN — a public business identifier the tax invoice must carry for the buyer '
  'to claim input-tax credit. Check character validated (kv_gstin_valid). Kept out of logs and audit rows (those carry gstin_masked). A '
  'profile submitted before 0256 holds only the mask and must be submitted again for its invoices to carry the GSTIN. Cleared on erasure.';

-- ------------------------------------------------------------------------------------------------------------------
-- 256.6  THE PLATFORM'S ORGANISATION DESK (D-10)
-- ------------------------------------------------------------------------------------------------------------------
ALTER TABLE kyc_documents
  ADD COLUMN platform_requested_by        uuid,          -- an admin-realm operator (platform_operators.admin_user_id; no FK — 0118)
  ADD COLUMN platform_requested_at        timestamptz,
  ADD COLUMN platform_requested_act       varchar(10),
  ADD COLUMN platform_request_reason_code varchar(60),
  ADD COLUMN platform_request_note        varchar(500),
  ADD COLUMN platform_decided_by          uuid;          -- the SECOND operator, who approved the request
ALTER TABLE kyc_documents
  ADD CONSTRAINT ck_kyc_platform_request_shape CHECK (
        (platform_requested_by IS NULL) = (platform_requested_at IS NULL)
    AND (platform_requested_by IS NULL) = (platform_requested_act IS NULL)
    AND (platform_requested_by IS NOT NULL OR (platform_request_reason_code IS NULL AND platform_request_note IS NULL))),
  ADD CONSTRAINT ck_kyc_platform_act CHECK (platform_requested_act IS NULL OR platform_requested_act IN ('verify', 'reject')),
  ADD CONSTRAINT ck_kyc_platform_only_org CHECK (platform_requested_by IS NULL OR subject_kind = 'organisation'),
  ADD CONSTRAINT ck_kyc_platform_reject_says_why CHECK (platform_requested_act IS DISTINCT FROM 'reject' OR platform_request_reason_code IS NOT NULL),
  ADD CONSTRAINT ck_kyc_platform_two_people CHECK (
    platform_decided_by IS NULL OR (platform_requested_by IS NOT NULL AND platform_decided_by <> platform_requested_by));
COMMENT ON COLUMN kyc_documents.platform_requested_by IS
  'PC-56 KYC-1c (0256, D-10): the platform operator who REQUESTED a decision on this organisation document (admin realm). A different '
  'operator approves it (platform_decided_by) — CHECK ck_kyc_platform_two_people.';
COMMENT ON COLUMN kyc_documents.platform_decided_by IS
  'PC-56 KYC-1c (0256, D-10): the platform operator who APPROVED the request and so decided the document. reviewed_by stays NULL (operators '
  'are not users). Never the requester; never set by the tenant realm (no kv_app grant).';

-- 0180's guard, with ONE clause changed: a desk decision names its reviewer, OR the platform's checker (asserted text injection).
DO $inject$
DECLARE v_def text; v_new text;
  v_old constant text := E'IF NEW.reviewed_by IS NULL THEN\n        RAISE EXCEPTION ''kyc_documents %: a desk decision names its reviewer''';
  v_rep constant text := E'IF NEW.reviewed_by IS NULL AND NEW.platform_decided_by IS NULL THEN  -- PC-56 KYC-1c (0256): or the platform''s checker\n        RAISE EXCEPTION ''kyc_documents %: a desk decision names its reviewer''';
BEGIN
  v_def := pg_get_functiondef('trg_kyc_documents_guard'::regproc);
  IF position('PC-56 KYC-1c (0256)' IN v_def) = 0 THEN
    IF position(v_old IN v_def) = 0 THEN
      RAISE EXCEPTION '0256: trg_kyc_documents_guard no longer carries 0180''s reviewer clause — re-derive the platform clause by hand';
    END IF;
    v_new := replace(v_def, v_old, v_rep);
    EXECUTE v_new;
    IF position('PC-56 KYC-1c (0256)' IN pg_get_functiondef('trg_kyc_documents_guard'::regproc)) = 0 THEN
      RAISE EXCEPTION '0256: the platform clause did not land in trg_kyc_documents_guard';
    END IF;
  END IF;
END
$inject$;

CREATE OR REPLACE FUNCTION trg_kyc_documents_platform_review() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE v_platform_changed boolean;
BEGIN
  v_platform_changed := NEW.platform_requested_by IS DISTINCT FROM OLD.platform_requested_by
    OR NEW.platform_requested_at IS DISTINCT FROM OLD.platform_requested_at
    OR NEW.platform_requested_act IS DISTINCT FROM OLD.platform_requested_act
    OR NEW.platform_request_reason_code IS DISTINCT FROM OLD.platform_request_reason_code
    OR NEW.platform_request_note IS DISTINCT FROM OLD.platform_request_note
    OR NEW.platform_decided_by IS DISTINCT FROM OLD.platform_decided_by;
  IF v_platform_changed AND OLD.status <> 'pending' THEN
    RAISE EXCEPTION '[ORG_KYC_NOT_PENDING] kyc_documents %: the platform acts only on a pending organisation document (it is %) — PC-56 KYC-1c', OLD.id, OLD.status
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.platform_decided_by IS NOT NULL AND OLD.platform_decided_by IS NULL THEN
    -- the approval: exactly what was requested, by somebody else (the CHECK), and the document moves in the same statement
    IF NEW.status IS NOT DISTINCT FROM OLD.status
       OR NEW.status IS DISTINCT FROM (CASE NEW.platform_requested_act WHEN 'verify' THEN 'verified' ELSE 'rejected' END)::kyc_status THEN
      RAISE EXCEPTION '[ORG_KYC_NOT_AS_REQUESTED] kyc_documents %: the platform approves exactly the decision that was requested — PC-56 KYC-1c', OLD.id
        USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.platform_requested_by IS DISTINCT FROM OLD.platform_requested_by OR NEW.platform_requested_act IS DISTINCT FROM OLD.platform_requested_act
       OR NEW.platform_request_reason_code IS DISTINCT FROM OLD.platform_request_reason_code THEN
      RAISE EXCEPTION '[ORG_KYC_REQUEST_CHANGED] kyc_documents %: a request is approved as it stands, never rewritten in the approval — PC-56 KYC-1c', OLD.id
        USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.reviewed_by IS NOT NULL THEN
      RAISE EXCEPTION '[ORG_KYC_TWO_DESKS] kyc_documents %: a document is decided by the tenant desk OR by the platform, never both — PC-56 KYC-1c', OLD.id
        USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.platform_requested_act = 'reject' AND NEW.reason_code IS DISTINCT FROM NEW.platform_request_reason_code THEN
      RAISE EXCEPTION '[ORG_KYC_NOT_AS_REQUESTED] kyc_documents %: the rejection carries the requested reason — PC-56 KYC-1c', OLD.id USING ERRCODE = 'check_violation';
    END IF;
  ELSIF NEW.status IS DISTINCT FROM OLD.status AND NEW.status IN ('verified', 'rejected') AND NEW.reviewed_by IS NULL
        AND NEW.platform_decided_by IS NOT DISTINCT FROM OLD.platform_decided_by THEN
    RAISE EXCEPTION '[ORG_KYC_SECOND_OPERATOR_REQUIRED] kyc_documents %: a decision without a desk reviewer is the platform''s, and needs its second operator — PC-56 KYC-1c', OLD.id
      USING ERRCODE = 'check_violation';
  END IF;
  -- (a decided document's later moves — verified → expired — are 0180's guard's business, unchanged)
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_kyc_documents_platform_review ON kyc_documents;
CREATE TRIGGER trg_kyc_documents_platform_review BEFORE UPDATE ON kyc_documents
  FOR EACH ROW EXECUTE FUNCTION trg_kyc_documents_platform_review();

ALTER TABLE kyc_document_decisions ADD COLUMN decided_by_admin uuid;   -- admin-realm operator (0118: no FK)
ALTER TABLE kyc_document_decisions DROP CONSTRAINT ck_kdd_via;
ALTER TABLE kyc_document_decisions ADD CONSTRAINT ck_kdd_via CHECK (via IN ('desk', 'submitter', 'ekyc', 'expiry_job', 'platform'));
ALTER TABLE kyc_document_decisions ADD CONSTRAINT ck_kdd_platform_admin CHECK (
  (via = 'platform') = (decided_by_admin IS NOT NULL) AND (via <> 'platform' OR (decided_by IS NULL AND act IN ('reveal', 'verify', 'reject'))));
ALTER TABLE kyc_document_decisions DROP CONSTRAINT ck_kdd_human_acts;
ALTER TABLE kyc_document_decisions ADD CONSTRAINT ck_kdd_human_acts CHECK (
  act NOT IN ('reject', 'request_more', 'reveal', 'submit') OR decided_by IS NOT NULL OR (via = 'platform' AND decided_by_admin IS NOT NULL));
ALTER TABLE kyc_document_decisions DROP CONSTRAINT ck_kdd_reveal_reasoned;
ALTER TABLE kyc_document_decisions ADD CONSTRAINT ck_kdd_reveal_reasoned CHECK (
  act <> 'reveal' OR ((decided_by IS NOT NULL OR decided_by_admin IS NOT NULL) AND note IS NOT NULL AND char_length(btrim(note)) >= 20 AND from_status = to_status));
ALTER TABLE kyc_document_decisions DROP CONSTRAINT ck_kdd_verify_who;
ALTER TABLE kyc_document_decisions ADD CONSTRAINT ck_kdd_verify_who CHECK (
  act <> 'verify' OR (via = 'desk' AND decided_by IS NOT NULL) OR (via = 'ekyc' AND decided_by IS NULL)
  OR (via = 'platform' AND decided_by IS NULL AND decided_by_admin IS NOT NULL));
COMMENT ON COLUMN kyc_document_decisions.decided_by_admin IS
  'PC-56 KYC-1c (0256, D-10): the platform operator (admin realm) behind a via=platform act — a reveal of an organisation document, or the '
  'second operator''s verify / reject. decided_by stays NULL for those (operators are not users).';

-- Two organisation-specific grounds for the platform desk (Law 6: the vocabulary is data). WHERE NOT EXISTS (the 0160 duplication finding).
-- The type is 0180's; guaranteed here too (ON CONFLICT DO NOTHING) so this file never depends on reference data it does not carry (TENANT-4d-5).
INSERT INTO lookup_types (code, default_name, is_tenant_extendable)
VALUES ('kyc_decision_reason', 'KYC decision reason', false)
ON CONFLICT (code) DO NOTHING;
INSERT INTO lookup_values (type_code, tenant_id, code, default_name, meta, sort_order)
SELECT 'kyc_decision_reason', NULL, v.code, v.name, v.meta::jsonb, v.ord
  FROM (VALUES
    ('registration_unverifiable', 'The registration could not be confirmed with the issuing registrar', '{"acts":["reject"],"needs_note":true,"subject":"organisation"}', 40),
    ('gstin_not_matching',        'The GSTIN on the document is not this organisation''s',              '{"acts":["reject"],"needs_note":false,"subject":"organisation"}', 41)
  ) AS v(code, name, meta, ord)
 WHERE NOT EXISTS (SELECT 1 FROM lookup_values x WHERE x.type_code = 'kyc_decision_reason' AND x.tenant_id IS NULL AND x.code = v.code);

-- GRANTS for the admin realm — exactly what the desk needs (REVOKE first: kv_admin held ALL on kyc_documents and NOTHING on the decisions).
REVOKE ALL ON kyc_documents FROM kv_admin;
GRANT SELECT ON kyc_documents TO kv_admin;
GRANT UPDATE (status, reason_code, reject_reason, last_decision, reviewed_at, updated_at,
              platform_requested_by, platform_requested_at, platform_requested_act, platform_request_reason_code, platform_request_note,
              platform_decided_by) ON kyc_documents TO kv_admin;
REVOKE ALL ON kyc_document_decisions FROM kv_admin;
GRANT SELECT ON kyc_document_decisions TO kv_admin;
GRANT INSERT (id, tenant_id, document_id, act, from_status, to_status, reason_code, note, decided_by_admin, via, idempotency_key, decided_at)
  ON kyc_document_decisions TO kv_admin;
GRANT SELECT ON kyc_doc_types, kyc_doc_type_roles, kyc_org_requirements TO kv_admin;

-- ------------------------------------------------------------------------------------------------------------------
-- 256.3  THE EXECUTOR, RE-CREATED WITH SIX ASSERTED CHANGES (the 0245 §245.4 pattern: a drifted body fails this file)
-- ------------------------------------------------------------------------------------------------------------------
DO $inject$
DECLARE v_def text; v_new text; r record;
BEGIN
  v_def := pg_get_functiondef('kv_dsr_erasure_execute(uuid,uuid)'::regprocedure);
  IF position('PC-56 KYC-1c (0256)' IN v_def) > 0 THEN RETURN; END IF;     -- re-run safe
  v_new := v_def;
  FOR r IN SELECT * FROM (VALUES
    -- (1) the RazorpayX fund accounts are queued BEFORE the vault reference is destroyed
    ('queue',
     E'  UPDATE bank_accounts SET vault_ref = ''erased:'' || id::text,',
     E'  -- PC-56 KYC-1c (0256) · D-18: each RazorpayX fund account (fa_…) is QUEUED for deactivation at RazorpayX before its reference is\n'
     || E'  -- destroyed below; the api job payout-provider-forget makes the documented call (never inside this transaction).\n'
     || E'  INSERT INTO payout_provider_erasures (request_id, bank_account_id, provider_code, fund_account_ref, fund_account_ref_sha256)\n'
     || E'  SELECT p_dsr, b.id, ''razorpayx'', b.vault_ref, encode(sha256(convert_to(b.vault_ref, ''UTF8'')), ''hex'')\n'
     || E'    FROM bank_accounts b WHERE b.user_id = u AND b.vault_ref ~ ''^fa_[A-Za-z0-9]{4,40}$''\n'
     || E'  ON CONFLICT (request_id, bank_account_id) DO NOTHING;\n'
     || E'  UPDATE bank_accounts SET vault_ref = ''erased:'' || id::text,'),
    -- (2) the bank_accounts evidence note
    ('bank_note',
     E'''vault reference destroyed on our side; provider-side deactivation not performed (no provider call exists)''',
     E'''vault reference destroyed on our side; RazorpayX fund account(s) queued for deactivation (payout_provider_erasures — evidence classes razorpayx_fund_accounts, razorpayx_contacts); the RazorpayX contact is not deactivated: contact_deactivation_undocumented'''),
    -- (3) the media_assets evidence note
    ('media_note',
     E'''rows soft-deleted; STORAGE DELETION PENDING (media_assets.storage_purge_requested_at) — no purge path exists yet''',
     E'''rows soft-deleted; storage objects QUEUED for deletion (media_assets.storage_purge_requested_at) — deleted by the worker job media-storage-purge while flag media_storage_purge is ON; evidence per object in media_storage_purge_evidence'''),
    -- (4) the summary's storagePurge
    ('summary',
     E'jsonb_build_object(''status'', ''pending'', ''reason'', ''no_storage_delete_path'')',
     E'jsonb_build_object(''status'', ''queued'', ''job'', ''media-storage-purge'', ''flag'', ''media_storage_purge'', ''evidence'', ''media_storage_purge_evidence'')'),
    -- (5b) the section comment that said no purge path exists
    ('media_comment',
     E'storage deletion RECORDED AS PENDING (no purge path exists — 245.3)',
     E'storage deletion QUEUED for the media-storage-purge job (0256)'),
    -- (5) the full GSTIN leaves with the mask
    ('gstin',
     E'UPDATE business_kyc_profiles SET legal_name = v_tomb, gstin_masked = NULL,',
     E'UPDATE business_kyc_profiles SET legal_name = v_tomb, gstin = NULL, gstin_masked = NULL,')
  ) AS t(tag, old_text, new_text) LOOP
    IF position(r.old_text IN v_new) = 0 THEN
      RAISE EXCEPTION '0256: kv_dsr_erasure_execute no longer carries the % text — re-derive the change by hand', r.tag;
    END IF;
    v_new := replace(v_new, r.old_text, r.new_text);
  END LOOP;
  EXECUTE v_new;
  v_def := pg_get_functiondef('kv_dsr_erasure_execute(uuid,uuid)'::regprocedure);
  IF position('PC-56 KYC-1c (0256)' IN v_def) = 0 OR position('INSERT INTO payout_provider_erasures' IN v_def) = 0
     OR position('no purge path exists' IN v_def) > 0 OR position('no_storage_delete_path' IN v_def) > 0
     OR position('no provider call exists' IN v_def) > 0 OR position('gstin = NULL' IN v_def) = 0 THEN
    RAISE EXCEPTION '0256: the executor changes did not all land';
  END IF;
END
$inject$;
