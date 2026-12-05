-- ==================================================================================================================
-- MIGRATION 0254 — PC-56 KYC-1a · KYC, SAID TRULY (launch blocker 7, part 1: honesty, defects and guards; no provider).
-- Runner: db/scripts/migrate.js wraps this file in ONE transaction and records it in schema_migrations.
-- NEVER edit an applied migration — add a new numbered one. (0001–0253 are applied; nothing here edits them.)
-- Touches NO wallet / ledger table (not a CODEOWNERS money migration). LISTED FOR THE FOUNDER'S REVIEW ANYWAY, because 254.6 changes
-- WHO IS SETTLEMENT-ELIGIBLE (the farmer role now needs identity AND land, founder D-4) and 254.5 changes who may certify an
-- organisation (which gates the go-live "payouts" step, D-10). 254.8 adds money_path settings (maker-checker in the admin realm).
-- ==================================================================================================================
--
-- FOUNDER DOORS (2026-12-05, lead-applied under his standing mandate; each is his to confirm or reopen): D-2 platform pays, daily cap +
-- price per check as DB settings, NULL until he sets them, 3 eKYC starts per person per IST day · D-4 farmer settlement KYC = identity
-- AND land · D-6 Aadhaar only via DigiLocker, Aadhaar card IMAGES refused · D-7 an Aadhaar number is shown as its last 4 digits only ·
-- D-10 an organisation's own staff never certify the organisation (platform ops do, KYC-1c).
--
-- WHAT IS TRUE AFTER THIS FILE:
--   254.1  Flags, OFF (Law 10): `kyc_ekyc` (the provider eKYC path — start / verify; the founder's spend switch, separate from `kyc`,
--          which keeps the review desk and self-submission) and `kyc_bank_validation` (the ₹1 bank-account check, KYC-1b). Both are
--          also mobile keys (FLAGS-2 pattern: seed core/0009 carries the same rows).
--   254.2  A DPDP consent purpose `kyc_identity_verification` and a DRAFT v1 notice in en / hi / gu. THE WORDING IS LAWYER-OWED
--          (Aadhaar Act s.8, DPDP s.6): the version is left a DRAFT so it can still be corrected, and it is published (maker ≠ checker,
--          admin realm) only after the lawyer's text replaces it. A consent recorded before then carries the label 'v1' and a NULL
--          version pointer — which is what 0108 says an unpublished notice must look like.
--   254.3  `ekyc_sessions.consent_id` — the consent row a start was made under. Every session created after this migration must carry
--          one (CHECK on created_at; older rows are untouched). `provider_code` may no longer be the generic 'http' adapter, which
--          named no vendor (NOT VALID: earlier rows are kept as they are).
--   254.4  D-6 / D-7 on `kyc_documents`, underneath the API: a new `aadhaar` document carrying an uploaded IMAGE is refused, and an
--          `aadhaar` doc_no_masked that shows more than its last 4 digits is refused (23514). EXISTING rows are NAMED (counted in a
--          NOTICE), never rewritten: the Aadhaar images already in storage are KYC-1c's purge.
--   254.5  D-10 · an organisation document is decided (verified / rejected) only by somebody who holds NO active role in that
--          organisation. 0180 refused the tenant_admin only; any other staff member could certify the FPO. Existing decisions are
--          counted, not undone.
--   254.6  D-4 · `kyc_doc_type_roles.evidence_group`: a role is evidenced when EVERY group it has is satisfied by a verified, valid
--          document (one document per group — "any of" inside a group, "all of" across groups). The farmer role is land_record
--          (group 1) AND aadhaar (group 2: an eKYC / DigiLocker identity now counts toward the farmer role). Every other role keeps
--          one group, so nothing else changes. `kyc_role_has_valid_document` and `kyc_role_effective_status` (the money gate's read)
--          are re-defined group-aware: a farmer recorded `verified` on a land record alone now reads `pending` at the settlement
--          gate (or `expired` when an evidencing document lapsed). Their number is RAISEd as a NOTICE — the recorded statuses are
--          not rewritten.
--   254.7  Business KYC: the person a profile belongs to (who is also its only submitter) can never review it (23514).
--   254.8  D-2 · KYC spend as DATA: money_path settings for the daily cap and the price per check (NULL until the founder enters his
--          contract), the per-person daily start limit (3) and the zone of "a day" (IST); the per-person daily start counter
--          `kyc_ekyc_daily_starts` and the platform's day row `kyc_spend_daily`.
--
-- REVERSAL (hand-run, in this order):
--   DROP TABLE kyc_spend_daily; DROP TABLE kyc_ekyc_daily_starts;
--   DELETE FROM setting_definitions WHERE key LIKE 'kyc.%' AND description LIKE 'PC-56 KYC-1a%';
--   DROP TRIGGER trg_bkp_not_own_review ON business_kyc_profiles; DROP FUNCTION trg_bkp_not_own_review();
--   re-run 0180 section 180.7's two CREATE OR REPLACE FUNCTIONs (kyc_role_has_valid_document, kyc_role_effective_status);
--   DELETE FROM kyc_doc_type_roles WHERE doc_type_code = 'aadhaar' AND role_code = 'farmer';
--   ALTER TABLE kyc_doc_type_roles DROP CONSTRAINT ck_kdtr_evidence_group, DROP COLUMN evidence_group;
--   DROP TRIGGER trg_kyc_documents_org_outsider ON kyc_documents; DROP FUNCTION trg_kyc_documents_org_outsider();
--   DROP TRIGGER trg_kyc_documents_aadhaar_rule ON kyc_documents; DROP FUNCTION trg_kyc_documents_aadhaar_rule();
--   ALTER TABLE ekyc_sessions DROP CONSTRAINT ck_ekyc_sessions_consent_required, DROP CONSTRAINT ck_ekyc_sessions_provider_named,
--     DROP COLUMN consent_id;
--   DELETE FROM consent_purpose_notices WHERE version_id IN (SELECT id FROM consent_purpose_versions WHERE purpose_code = 'kyc_identity_verification');
--     (only while the version is still a draft — 0108's trigger refuses it afterwards, by design)
--   DELETE FROM consent_purpose_versions WHERE purpose_code = 'kyc_identity_verification';
--   DELETE FROM consent_purposes WHERE code = 'kyc_identity_verification';   (only if no consents row names it)
--   DELETE FROM feature_flags WHERE key IN ('kyc_ekyc', 'kyc_bank_validation');
-- ==================================================================================================================

-- ------------------------------------------------------------------------------------------------------------------
-- 254.1  THE FLAGS (OFF — Law 10; the founder switches them)
-- ------------------------------------------------------------------------------------------------------------------
INSERT INTO feature_flags (key, description, is_enabled, rollout_pct, rules) VALUES
  ('kyc_ekyc',
   'PC-56 KYC-1a (founder D-2, Law 10): the PROVIDER eKYC path — POST /v1/kyc/ekyc/start and /verify — and the app''s Aadhaar screen. Separate from `kyc` (the review desk and self-submission), so the paid checks can be switched off while the desk stays on. OFF = every eKYC route refuses EKYC_NOT_OFFERED. Kill-switch. Mirrors apps/mobile/src/core/flags/flags.ts (seed core/0009 carries the same row).',
   false, 100, '{}'),
  ('kyc_bank_validation',
   'PC-56 KYC-1a (founder D-3, Law 10): the ₹1 bank-account check (RazorpayX Fund Account Validation) — built in KYC-1b; nothing reads it ON yet. A bank account added today is saved as NOT YET VERIFIED. Kill-switch. Mirrors apps/mobile/src/core/flags/flags.ts (seed core/0009 carries the same row).',
   false, 100, '{}')
ON CONFLICT (key) DO NOTHING;

-- ------------------------------------------------------------------------------------------------------------------
-- 254.2  THE KYC CONSENT PURPOSE (DPDP s.6) AND ITS DRAFT NOTICE — LAWYER-OWED WORDING
-- ------------------------------------------------------------------------------------------------------------------
INSERT INTO consent_purposes (code, default_name, is_mandatory, current_version) VALUES
  ('kyc_identity_verification', 'Check my identity with an identity provider (KYC)', false, 'v1')
ON CONFLICT (code) DO NOTHING;

-- A DRAFT, not published: nobody drafted it through the maker-checker path (a migration wrote it — `is_backfilled` is the column 0108
-- gave exactly that fact) and the words are a placeholder until the lawyer's text replaces them.
INSERT INTO consent_purpose_versions (purpose_code, version, status, is_mandatory, change_reason, drafted_by, drafted_at, is_backfilled)
SELECT 'kyc_identity_verification', 'v1', 'draft', false,
       'PC-56 KYC-1a (0254): placeholder notice for the KYC identity check, written by a migration. LAWYER-OWED (Aadhaar Act s.8, DPDP s.6): publish only after the lawyer''s wording replaces it.',
       NULL, now(), true
 WHERE NOT EXISTS (SELECT 1 FROM consent_purpose_versions WHERE purpose_code = 'kyc_identity_verification' AND deleted_at IS NULL);

INSERT INTO consent_purpose_notices (version_id, language_code, notice_text, toggle_label)
SELECT v.id, n.lang, n.notice, n.label
  FROM consent_purpose_versions v
  CROSS JOIN (VALUES
    ('en', 'DRAFT — wording to be confirmed by our lawyer. To check who you are, we ask an identity provider to confirm your identity document. We keep only the result, the last 4 digits of the number and the date — never the full number, your photo, your address or your date of birth. You can refuse; your cooperative can still check your documents by hand. You can withdraw this consent at any time.',
           'I agree to an identity check for KYC'),
    ('hi', 'मसौदा — शब्द हमारे वकील द्वारा पुष्टि किए जाने हैं। आपकी पहचान जाँचने के लिए हम एक पहचान प्रदाता से आपके पहचान दस्तावेज़ की पुष्टि करवाते हैं। हम केवल परिणाम, नंबर के अंतिम 4 अंक और तारीख रखते हैं — पूरा नंबर, आपकी फ़ोटो, पता या जन्मतिथि कभी नहीं। आप मना कर सकते हैं; आपकी सहकारी संस्था फिर भी आपके दस्तावेज़ हाथ से जाँच सकती है। आप यह सहमति कभी भी वापस ले सकते हैं।',
           'मैं KYC के लिए पहचान जाँच की सहमति देता/देती हूँ'),
    ('gu', 'મુસદ્દો — શબ્દો અમારા વકીલ દ્વારા પુષ્ટિ થવાના બાકી છે. તમારી ઓળખ તપાસવા માટે અમે એક ઓળખ પ્રદાતાને તમારા ઓળખ દસ્તાવેજની પુષ્ટિ કરવા કહીએ છીએ. અમે ફક્ત પરિણામ, નંબરના છેલ્લા 4 અંક અને તારીખ રાખીએ છીએ — આખો નંબર, તમારો ફોટો, સરનામું કે જન્મતારીખ ક્યારેય નહીં. તમે ના પાડી શકો છો; તમારી સહકારી સંસ્થા તો પણ તમારા દસ્તાવેજો હાથથી તપાસી શકે છે. તમે આ સંમતિ ક્યારેય પણ પાછી ખેંચી શકો છો.',
           'હું KYC માટે ઓળખ તપાસ માટે સંમતિ આપું છું')
  ) AS n(lang, notice, label)
 WHERE v.purpose_code = 'kyc_identity_verification' AND v.version = 'v1' AND v.status = 'draft' AND v.deleted_at IS NULL
   AND NOT EXISTS (SELECT 1 FROM consent_purpose_notices x WHERE x.version_id = v.id AND x.language_code = n.lang);

-- ------------------------------------------------------------------------------------------------------------------
-- 254.3  AN eKYC SESSION NAMES THE CONSENT IT WAS STARTED UNDER, AND THE VENDOR THAT RAN IT
-- ------------------------------------------------------------------------------------------------------------------
ALTER TABLE ekyc_sessions ADD COLUMN IF NOT EXISTS consent_id uuid;
COMMENT ON COLUMN ekyc_sessions.consent_id IS
  'PC-56 KYC-1a (0254): the consents row (purpose kyc_identity_verification, a grant) this start was made under. Required for every session created after 0254 (ck_ekyc_sessions_consent_required); NULL only on older rows.';
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ck_ekyc_sessions_consent_required') THEN
    -- the instant this migration runs, written into the constraint as a literal (a CHECK cannot call now())
    EXECUTE format('ALTER TABLE ekyc_sessions ADD CONSTRAINT ck_ekyc_sessions_consent_required CHECK (consent_id IS NOT NULL OR created_at < %L::timestamptz)', now());
  END IF;
END $$;
ALTER TABLE ekyc_sessions DROP CONSTRAINT IF EXISTS ck_ekyc_sessions_provider_named;
ALTER TABLE ekyc_sessions ADD CONSTRAINT ck_ekyc_sessions_provider_named CHECK (provider_code <> 'http') NOT VALID;
COMMENT ON COLUMN ekyc_sessions.provider_code IS
  'The provider that ran the check, by its own code (sandbox in dev/test; the vendor''s code from KYC-1b). Never the generic ''http'' adapter, which named no vendor (0254, NOT VALID: older rows kept).';

-- ------------------------------------------------------------------------------------------------------------------
-- 254.4  D-6 / D-7 · NO AADHAAR CARD IMAGES, AND AN AADHAAR NUMBER IS ITS LAST 4 DIGITS
-- ------------------------------------------------------------------------------------------------------------------
DO $$
DECLARE n_img int; n_mask int;
BEGIN
  SELECT count(*) INTO n_img FROM kyc_documents k
   WHERE k.doc_type_code = 'aadhaar' AND k.media_id IS NOT NULL AND k.deleted_at IS NULL;
  SELECT count(*) INTO n_mask FROM kyc_documents k
   WHERE k.doc_type_code = 'aadhaar' AND k.doc_no_masked IS NOT NULL AND k.deleted_at IS NULL
     AND regexp_replace(k.doc_no_masked, '[[:space:]-]', '', 'g') !~ '^[Xx•*]{8}[0-9]{4}$';
  RAISE NOTICE '0254 (KYC-1a, D-6): % aadhaar KYC document(s) carry an uploaded image — kept, NOT rewritten; listed for the KYC-1c storage purge', n_img;
  RAISE NOTICE '0254 (KYC-1a, D-7): % aadhaar KYC document(s) show more than the last 4 digits in doc_no_masked — kept, NOT rewritten; listed for review', n_mask;
END $$;

CREATE OR REPLACE FUNCTION trg_kyc_documents_aadhaar_rule() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE v_code text;
BEGIN
  -- resolved here (not from NEW.doc_type_code, which 0180's guard fills in its own trigger)
  SELECT code INTO v_code FROM lookup_values WHERE id = NEW.doc_type_id AND type_code = 'doc_type';
  IF v_code = 'aadhaar' THEN
    -- On UPDATE only a change that INTRODUCES a violation is refused (attaching an image, widening a mask, retyping a row to Aadhaar);
    -- clearing or de-identifying a legacy row (DPDP-1 erasure, 0245) always passes — an erasure is never blocked by this rule.
    IF NEW.media_id IS NOT NULL AND (TG_OP = 'INSERT' OR NEW.media_id IS DISTINCT FROM OLD.media_id OR NEW.doc_type_id IS DISTINCT FROM OLD.doc_type_id) THEN
      RAISE EXCEPTION 'kyc_documents: an Aadhaar card image is not accepted — Aadhaar is checked only through DigiLocker (AADHAAR_IMAGE_REFUSED) — PC-56 KYC-1a D-6'
        USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.doc_no_masked IS NOT NULL AND regexp_replace(NEW.doc_no_masked, '[[:space:]-]', '', 'g') !~ '^[Xx•*]{8}[0-9]{4}$'
       AND (TG_OP = 'INSERT' OR NEW.doc_no_masked IS DISTINCT FROM OLD.doc_no_masked OR NEW.doc_type_id IS DISTINCT FROM OLD.doc_type_id) THEN
      RAISE EXCEPTION 'kyc_documents: an Aadhaar number is stored as its last 4 digits only (XXXXXXXX1234) — PC-56 KYC-1a D-7'
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_kyc_documents_aadhaar_rule ON kyc_documents;
-- lead QA (KYC-1a): INSERT *and* UPDATE of the columns that carry the rule — an UPDATE must not attach a card image to an Aadhaar row
-- or widen its mask either. Untouched legacy rows (counted above) are not re-checked by unrelated updates (status, review fields).
CREATE TRIGGER trg_kyc_documents_aadhaar_rule BEFORE INSERT OR UPDATE OF media_id, doc_no_masked, doc_type_id ON kyc_documents
  FOR EACH ROW EXECUTE FUNCTION trg_kyc_documents_aadhaar_rule();

-- ------------------------------------------------------------------------------------------------------------------
-- 254.5  D-10 · AN ORGANISATION IS NEVER CERTIFIED BY ITS OWN STAFF
-- ------------------------------------------------------------------------------------------------------------------
DO $$
DECLARE n int;
BEGIN
  SELECT count(*) INTO n FROM kyc_documents k
   WHERE k.subject_kind = 'organisation' AND k.status IN ('verified', 'rejected') AND k.reviewed_by IS NOT NULL AND k.deleted_at IS NULL
     AND EXISTS (SELECT 1 FROM user_tenant_roles utr WHERE utr.tenant_id = k.tenant_id AND utr.user_id = k.reviewed_by AND utr.deleted_at IS NULL);
  RAISE NOTICE '0254 (KYC-1a, D-10): % organisation KYC decision(s) were taken by the organisation''s own staff — kept, NOT undone; listed for the platform review (KYC-1c)', n;
END $$;

CREATE OR REPLACE FUNCTION trg_kyc_documents_org_outsider() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.subject_kind = 'organisation' AND NEW.status IS DISTINCT FROM OLD.status AND NEW.status IN ('verified', 'rejected')
     AND NEW.reviewed_by IS NOT NULL AND EXISTS (
       SELECT 1 FROM user_tenant_roles utr
        WHERE utr.tenant_id = NEW.tenant_id AND utr.user_id = NEW.reviewed_by AND utr.is_active AND utr.deleted_at IS NULL) THEN
    RAISE EXCEPTION 'kyc_documents %: the organisation''s own staff cannot certify the organisation''s documents (ORG_STAFF_SELF_CERTIFICATION) — PC-56 KYC-1a D-10', OLD.id
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_kyc_documents_org_outsider ON kyc_documents;
CREATE TRIGGER trg_kyc_documents_org_outsider BEFORE UPDATE OF status ON kyc_documents
  FOR EACH ROW EXECUTE FUNCTION trg_kyc_documents_org_outsider();

-- ------------------------------------------------------------------------------------------------------------------
-- 254.6  D-4 · THE FARMER ROLE NEEDS IDENTITY AND LAND
-- ------------------------------------------------------------------------------------------------------------------
ALTER TABLE kyc_doc_type_roles ADD COLUMN IF NOT EXISTS evidence_group smallint NOT NULL DEFAULT 1;
ALTER TABLE kyc_doc_type_roles DROP CONSTRAINT IF EXISTS ck_kdtr_evidence_group;
ALTER TABLE kyc_doc_type_roles ADD CONSTRAINT ck_kdtr_evidence_group CHECK (evidence_group BETWEEN 1 AND 9);
COMMENT ON COLUMN kyc_doc_type_roles.evidence_group IS
  'PC-56 KYC-1a (0254, founder D-4): a role is evidenced when EVERY evidence group it has holds a verified, valid document of one of the group''s types ("any of" inside a group, "all of" across groups). One group = 0180''s rule unchanged.';

INSERT INTO kyc_doc_type_roles (doc_type_code, role_code, rationale, evidence_group) VALUES
  ('aadhaar', 'farmer', 'PC-56 KYC-1a (founder D-4): a farmer''s settlement KYC is identity AND land — the identity half (DigiLocker / eKYC Aadhaar).', 2)
ON CONFLICT (doc_type_code, role_code) DO NOTHING;

CREATE OR REPLACE FUNCTION kyc_role_has_valid_document(p_tenant uuid, p_user uuid, p_role_code text) RETURNS boolean LANGUAGE sql STABLE AS $$
  -- PC-56 KYC-1a (0254): EVERY evidence group of the role holds a verified, unexpired document (0180: any one document).
  SELECT EXISTS (SELECT 1 FROM kyc_doc_type_roles m0 WHERE m0.role_code = p_role_code AND m0.deleted_at IS NULL)
     AND NOT EXISTS (
       SELECT 1 FROM (SELECT DISTINCT g.evidence_group FROM kyc_doc_type_roles g WHERE g.role_code = p_role_code AND g.deleted_at IS NULL) grp
        WHERE NOT EXISTS (
          SELECT 1 FROM kyc_documents k
            JOIN kyc_doc_type_roles m ON m.doc_type_code = k.doc_type_code AND m.role_code = p_role_code AND m.deleted_at IS NULL
                                     AND m.evidence_group = grp.evidence_group
           WHERE k.tenant_id = p_tenant AND k.subject_kind = 'user' AND k.user_id = p_user AND k.deleted_at IS NULL
             AND k.status = 'verified' AND (k.valid_until IS NULL OR k.valid_until >= kyc_tenant_today(p_tenant))
             AND (k.role_id IS NULL OR k.role_id = (SELECT r.id FROM roles r WHERE r.code = p_role_code))))
$$;

-- THE MONEY GATE'S READ, group-aware. Recorded `verified`, an evidencing document on file, and the groups NOT all satisfied:
--   • a group whose evidence has LAPSED (verified past its date, or expired) → `expired` (0180's answer);
--   • otherwise a group has no document at all (a farmer verified on a land record alone, before D-4) → `pending`.
-- A role with NO evidencing document on file keeps its recorded status, exactly as 0180 did.
CREATE OR REPLACE FUNCTION kyc_role_effective_status(p_tenant uuid, p_user uuid, p_role_code text, p_recorded text) RETURNS text LANGUAGE sql STABLE AS $$
  SELECT CASE
    WHEN p_recorded = 'verified'
     AND EXISTS (SELECT 1 FROM kyc_documents k
                   JOIN kyc_doc_type_roles m ON m.doc_type_code = k.doc_type_code AND m.role_code = p_role_code AND m.deleted_at IS NULL
                  WHERE k.tenant_id = p_tenant AND k.subject_kind = 'user' AND k.user_id = p_user AND k.deleted_at IS NULL
                    AND k.status IN ('verified', 'expired')
                    AND (k.role_id IS NULL OR k.role_id = (SELECT r.id FROM roles r WHERE r.code = p_role_code)))
     AND NOT kyc_role_has_valid_document(p_tenant, p_user, p_role_code)
    THEN CASE WHEN EXISTS (
           SELECT 1 FROM kyc_documents k
             JOIN kyc_doc_type_roles m ON m.doc_type_code = k.doc_type_code AND m.role_code = p_role_code AND m.deleted_at IS NULL
            WHERE k.tenant_id = p_tenant AND k.subject_kind = 'user' AND k.user_id = p_user AND k.deleted_at IS NULL
              AND (k.status = 'expired' OR (k.status = 'verified' AND k.valid_until IS NOT NULL AND k.valid_until < kyc_tenant_today(p_tenant)))
              AND (k.role_id IS NULL OR k.role_id = (SELECT r.id FROM roles r WHERE r.code = p_role_code))
              AND NOT EXISTS (
                SELECT 1 FROM kyc_documents v
                  JOIN kyc_doc_type_roles mv ON mv.doc_type_code = v.doc_type_code AND mv.role_code = p_role_code AND mv.deleted_at IS NULL
                                            AND mv.evidence_group = m.evidence_group
                 WHERE v.tenant_id = p_tenant AND v.subject_kind = 'user' AND v.user_id = p_user AND v.deleted_at IS NULL
                   AND v.status = 'verified' AND (v.valid_until IS NULL OR v.valid_until >= kyc_tenant_today(p_tenant))
                   AND (v.role_id IS NULL OR v.role_id = (SELECT r.id FROM roles r WHERE r.code = p_role_code))))
         THEN 'expired' ELSE 'pending' END
    ELSE p_recorded END
$$;

DO $$
DECLARE n int;
BEGIN
  SELECT count(*) INTO n FROM user_tenant_roles utr JOIN roles r ON r.id = utr.role_id
   WHERE r.code = 'farmer' AND utr.kyc_status = 'verified' AND utr.deleted_at IS NULL
     AND kyc_role_effective_status(utr.tenant_id, utr.user_id, 'farmer', 'verified') <> 'verified';
  RAISE NOTICE '0254 (KYC-1a, D-4): % farmer role(s) recorded verified on a land record without identity evidence now read pending/expired at the settlement gate — recorded status NOT rewritten', n;
END $$;

-- ------------------------------------------------------------------------------------------------------------------
-- 254.7  BUSINESS KYC · NOBODY REVIEWS THEIR OWN PROFILE (the subject is also its only submitter: maker ≠ checker)
-- ------------------------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION trg_bkp_not_own_review() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.reviewed_by IS NOT NULL AND (NEW.reviewed_by = NEW.user_id OR NEW.reviewed_by = NEW.created_by) THEN
    RAISE EXCEPTION 'business_kyc_profiles %: the person a business profile belongs to (its submitter) cannot review it (BUSINESS_KYC_MAKER_IS_CHECKER) — PC-56 KYC-1a', OLD.id
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_bkp_not_own_review ON business_kyc_profiles;
CREATE TRIGGER trg_bkp_not_own_review BEFORE UPDATE OF status, reviewed_by ON business_kyc_profiles
  FOR EACH ROW EXECUTE FUNCTION trg_bkp_not_own_review();

-- ------------------------------------------------------------------------------------------------------------------
-- 254.8  D-2 · KYC SPEND AS DATA
-- ------------------------------------------------------------------------------------------------------------------
INSERT INTO setting_definitions (key, value_type, scope, risk_class, default_value, description) VALUES
  ('kyc.daily_cap_paise', 'int', 'platform', 'money_path', 'null',
   'PC-56 KYC-1a (0254, founder D-2): the platform''s daily spend cap on PAID identity / bank checks, in paise. NULL until the founder sets it from his vendor contract; while NULL every paid check is refused by name (kyc_cap_unset). Admin realm settings-ops, maker-checker (money_path).'),
  ('kyc.price_paise.aadhaar_digilocker', 'int', 'platform', 'money_path', 'null',
   'PC-56 KYC-1a (0254, founder D-2): the price of ONE DigiLocker Aadhaar check in paise, from the vendor contract. NULL = unset: the check is refused by name (kyc_price_unset), never priced by guess.'),
  ('kyc.price_paise.pan', 'int', 'platform', 'money_path', 'null',
   'PC-56 KYC-1a (0254, founder D-2): the price of ONE PAN check in paise, from the vendor contract. NULL = unset: refused by name (kyc_price_unset).'),
  ('kyc.price_paise.gstin', 'int', 'platform', 'money_path', 'null',
   'PC-56 KYC-1a (0254, founder D-2): the price of ONE GSTIN check in paise, from the vendor contract. NULL = unset: refused by name (kyc_price_unset).'),
  ('kyc.price_paise.bank_validation', 'int', 'platform', 'money_path', 'null',
   'PC-56 KYC-1a (0254, founder D-2/D-3): the price of ONE bank-account validation (₹1 deposit + fee) in paise, from the RazorpayX contract. NULL = unset: refused by name (kyc_price_unset).'),
  ('kyc.max_ekyc_starts_per_user_per_day', 'int', 'platform', 'money_path', '3',
   'PC-56 KYC-1a (0254, founder D-2): how many eKYC verifications ONE person may start in one budget day (IST). The 4th is refused by name (EKYC_DAILY_LIMIT) before any provider is called.'),
  ('kyc.budget_timezone', 'string', 'platform', 'ordinary', '"Asia/Kolkata"',
   'PC-56 KYC-1a (0254, founder D-2): the zone whose calendar day is the KYC budget day (IST).')
ON CONFLICT (key) DO NOTHING;

-- One row per person per budget day: the eKYC starts they made (a start is counted BEFORE the provider is called — a call that then
-- fails was still a call). Person-level, like `consents` (no tenant: the limit is per person, not per cooperative).
CREATE TABLE IF NOT EXISTS kyc_ekyc_daily_starts (
  user_id    uuid NOT NULL REFERENCES users(id),
  day        date NOT NULL,
  starts     integer NOT NULL DEFAULT 0 CHECK (starts >= 0),
  refused    integer NOT NULL DEFAULT 0 CHECK (refused >= 0),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, day)
);
COMMENT ON TABLE kyc_ekyc_daily_starts IS
  'PC-56 KYC-1a (0254, founder D-2): eKYC starts per person per budget day (IST). The limit is the setting kyc.max_ekyc_starts_per_user_per_day; the row is locked and moved in its own short transaction before any provider call. Holds no identity number.';
-- 0014 / 0018's DEFAULT PRIVILEGES would hand kv_relay every write on a new table: revoked first, then exactly these
REVOKE ALL ON kyc_ekyc_daily_starts FROM PUBLIC, kv_app, kv_relay, kv_readonly, kv_admin;
GRANT SELECT, INSERT, UPDATE ON kyc_ekyc_daily_starts TO kv_app;
GRANT SELECT ON kyc_ekyc_daily_starts TO kv_readonly, kv_admin;

-- The platform's estimated spend on PAID checks per budget day (the cap's ledger — an estimate from the price settings, never an
-- invoice). Written only when a paid provider exists (KYC-1b); in 1a no paid check can run.
CREATE TABLE IF NOT EXISTS kyc_spend_daily (
  day             date NOT NULL,
  scope           varchar(20) NOT NULL DEFAULT 'platform' CHECK (scope = 'platform'),
  checks          integer NOT NULL DEFAULT 0 CHECK (checks >= 0),
  estimated_paise bigint NOT NULL DEFAULT 0 CHECK (estimated_paise >= 0),
  refused         integer NOT NULL DEFAULT 0 CHECK (refused >= 0),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (day, scope)
);
COMMENT ON TABLE kyc_spend_daily IS
  'PC-56 KYC-1a (0254, founder D-2): the platform''s estimated spend on paid KYC checks per budget day (IST), against kyc.daily_cap_paise. Locked and moved in its own short transaction before a paid provider call.';
REVOKE ALL ON kyc_spend_daily FROM PUBLIC, kv_app, kv_relay, kv_readonly, kv_admin;
GRANT SELECT, INSERT, UPDATE ON kyc_spend_daily TO kv_app;
GRANT SELECT ON kyc_spend_daily TO kv_readonly, kv_admin;
