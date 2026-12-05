-- ==================================================================================================================
-- MIGRATION 0262 — PC-56 FOLLOW-2a · THE DESK BELONGS TO THE PLATFORM — the tenant role `support_agent` (the "platform
-- support desk" that decides buyer disputes, approves refunds and moderates reviews) is FROZEN in the tenant realm, and no
-- per-person override may hand its three trust keys (`dispute.resolve`, `order.refund`, `review.moderate`) to anyone from
-- the tenant realm. Two guard functions, two triggers, two comments and a preflight NOTICE; no table, no column, no grant,
-- no policy, no flag, no row rewritten.
-- (F8-Q1 = A and F8-Q2 = yes, lead-applied 2026-12-05 under the founder's standing mandate; his to confirm or reopen.
-- Survey `wave-reports/survey_follow2.md` §1 (+ §7 P1, P2); brief `wave-reports/brief_follow2a.md` §D.)
-- Runner: db/scripts/migrate.js wraps this file in ONE transaction and records it in schema_migrations.
-- NEVER edit an applied migration — add a new numbered one. (0001–0261 are applied; nothing here edits them. 0238's
-- `trg_utr_no_gov_role` is the shape copied; 0199's `assert_override_gate()` / `trg_spo_gate` is left exactly as it is —
-- the override refusal below is a SEPARATE trigger beside it, so no body is re-created and no body-guard is needed.)
--
-- CLASS — TRUST (CODEOWNERS, the founder's Law 9 review). It moves no rupee and touches no ledger, wallet or money column.
-- It decides WHO MAY BE MADE the desk that releases a buyer's refund (0139 / 0217). REFUSING DIRECTION ONLY.
--
-- ==================================================================================================================
--
-- WHAT WAS TRUE (survey §1, file:line there):
--   • 0217 (:20-29) says buyer disputes are decided by "the PLATFORM SUPPORT DESK, never by the selling organisation", then
--     grants `order.refund` to the TENANT role `support_agent` (seed core/0004:17 scope 'tenant'), which already held
--     `dispute.resolve`; 0218 (:40-42) adds `review.moderate` on the same premise. In SQL the "desk" was an ordinary tenant
--     role, and a tenant administrator could seat it through FOUR doors: team invite, team add-directly (the live door —
--     `staff_invites` is OFF), role assign, and a per-person override of the keys themselves (whose checker is a second
--     tenant_admin — the same organisation).
--   • The three trust keys are the ONLY ones support_agent holds that tenant_admin lacks (survey §1), so freezing the role in
--     the tenant realm takes nothing from a tenant that its administrator cannot already do.
--
-- WHAT IS TRUE AFTER THIS FILE
--   262.1  user_tenant_roles_no_support_desk() + trg_utr_no_support_desk_role (BEFORE INSERT OR UPDATE OF role_id, is_active,
--          approved_at, deleted_at ON user_tenant_roles, FOR EACH ROW) — 0238's shape, line for line: outside the admin realm
--          a row whose role is `support_agent` may not BECOME active (an active insert, an approval, a re-activation, a
--          re-approval, a row moved onto the role, an un-delete). Raises `[SUPPORT_DESK_IS_PLATFORM] …` (check_violation),
--          which the API names (`modules/identity/domain/swc.errors.ts`).
--   262.2  staff_overrides_no_desk_keys() + trg_spo_desk_keys_are_platform (BEFORE INSERT OR UPDATE ON
--          staff_permission_overrides, FOR EACH ROW): outside the admin realm an override may not BECOME a live grant of
--          `dispute.resolve`, `order.refund` or `review.moderate` (an insert, a re-grant, a un-revoke, a row moved onto the
--          key or onto another assignment). A DENY (is_granted = false) and a revoke stay allowed — taking a key away is the
--          refusing direction. Named `trg_spo_desk_keys_…` so it fires BEFORE 0199's `trg_spo_gate` (PostgreSQL fires
--          BEFORE row triggers in name order): the refusal is named for what it is, not as a missing checker.
--   262.3  COMMENTs on both triggers; a preflight NOTICE counting the active tenant seats and live overrides — REWRITES NONE.
--
-- THE ADMIN REALM — how 0238 decides it (`kv_admin`, or a superuser as pg_roles knows one: the 0203 rule), with ONE change
-- the brief orders (REVIEW-1 G2-F7): the realm is read from `session_user`, never `current_user`. Inside a SECURITY DEFINER
-- owned by a superuser `current_user` is that owner, so any present or future definer writing user_tenant_roles would have
-- carried the tenant through 0238's exemption silently; `session_user` is the LOGIN that opened the connection and does not
-- change inside a definer (0239:242 uses it for the same reason). Exempt: kv_admin's own login (the runbook path,
-- ops/runbooks/support-desk-seating.md), a superuser login (a migration, the test-harness owner fixtures, an operator).
--
-- SEATING A DESK AGENT: admin realm only, by runbook (ops/runbooks/support-desk-seating.md). No admin-api endpoint in this
-- wave (brief §D); FOLLOW-3 owns the audited "seat a desk agent in tenant X" endpoint (FIDO2, step-up).
--
-- NO GRANT / NO POLICY / NO NEW TABLE: the RLS gate count is unchanged. NO FLAG: a refusal on a trust path is not a
-- feature (the HOTFIX precedents). The `disputes` and `dispute_refunds` flags stay OFF; nothing is switched on.
--
-- REVERSAL (hand-run, never by the runner; revert the API's FOLLOW-2a code in modules/identity FIRST):
--   DROP TRIGGER IF EXISTS trg_utr_no_support_desk_role ON user_tenant_roles;  DROP FUNCTION IF EXISTS user_tenant_roles_no_support_desk();
--   DROP TRIGGER IF EXISTS trg_spo_desk_keys_are_platform ON staff_permission_overrides; DROP FUNCTION IF EXISTS staff_overrides_no_desk_keys();
-- ==================================================================================================================

-- ------------------------------------------------------------------------------------------------------------------
-- 262.1  THE TENANT support_agent IS FROZEN (F8-Q1 = A) — the 0238 shape, the realm read from session_user (G2-F7)
-- ------------------------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION user_tenant_roles_no_support_desk() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  realm boolean := session_user = 'kv_admin' OR EXISTS (SELECT 1 FROM pg_roles WHERE rolname = session_user AND rolsuper);
BEGIN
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
CREATE TRIGGER trg_utr_no_support_desk_role BEFORE INSERT OR UPDATE OF role_id, is_active, approved_at, deleted_at ON user_tenant_roles
  FOR EACH ROW EXECUTE FUNCTION user_tenant_roles_no_support_desk();

-- ------------------------------------------------------------------------------------------------------------------
-- 262.2  NO OVERRIDE HANDS OUT THE DESK'S KEYS FROM THE TENANT REALM (F8-Q1 = A, F8-Q2 = yes; survey §7 P2)
-- ------------------------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION staff_overrides_no_desk_keys() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  realm boolean := session_user = 'kv_admin' OR EXISTS (SELECT 1 FROM pg_roles WHERE rolname = session_user AND rolsuper);
BEGIN
  IF realm THEN RETURN NEW; END IF;
  IF NOT NEW.is_granted OR NEW.revoked_at IS NOT NULL THEN RETURN NEW; END IF;
  IF NEW.permission_code NOT IN ('dispute.resolve', 'order.refund', 'review.moderate') THEN RETURN NEW; END IF;
  IF TG_OP = 'INSERT'
     OR NOT OLD.is_granted
     OR OLD.revoked_at IS NOT NULL
     OR NEW.permission_code IS DISTINCT FROM OLD.permission_code
     OR NEW.user_tenant_role_id IS DISTINCT FROM OLD.user_tenant_role_id THEN
    RAISE EXCEPTION '[SUPPORT_DESK_IS_PLATFORM] % is a platform support-desk key — no per-person override grants it from inside an organisation — PC-56 FOLLOW-2a (0262)', NEW.permission_code
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_spo_desk_keys_are_platform ON staff_permission_overrides;
CREATE TRIGGER trg_spo_desk_keys_are_platform BEFORE INSERT OR UPDATE ON staff_permission_overrides
  FOR EACH ROW EXECUTE FUNCTION staff_overrides_no_desk_keys();

-- ------------------------------------------------------------------------------------------------------------------
-- 262.3  THE DECISION, ON THE TRIGGERS; EXISTING ROWS COUNTED, NEVER TOUCHED (D-16)
-- ------------------------------------------------------------------------------------------------------------------
COMMENT ON TRIGGER trg_utr_no_support_desk_role ON user_tenant_roles IS
  'PC-56 FOLLOW-2a (F8-Q1 = A, lead-applied 2026-12-05; the founder may reopen): the tenant role support_agent (dispute.resolve, '
  'order.refund, review.moderate) is the platform support desk — no row with it may become active outside the admin realm '
  '(session_user kv_admin or a superuser login). Seated by runbook: ops/runbooks/support-desk-seating.md. Existing rows are left as they were.';
COMMENT ON TRIGGER trg_spo_desk_keys_are_platform ON staff_permission_overrides IS
  'PC-56 FOLLOW-2a (F8-Q1 = A, F8-Q2 = yes): outside the admin realm no override may become a live GRANT of dispute.resolve, '
  'order.refund or review.moderate. Denies and revokes stay allowed. Fires before 0199 trg_spo_gate (name order).';

-- Self-assertions: both triggers bind their functions, enabled; the realm reads session_user in both bodies.
DO $$
DECLARE b1 text := pg_get_functiondef('user_tenant_roles_no_support_desk()'::regprocedure);
        b2 text := pg_get_functiondef('staff_overrides_no_desk_keys()'::regprocedure);
BEGIN
  IF position('session_user = ''kv_admin''' IN b1) = 0 OR position('session_user = ''kv_admin''' IN b2) = 0
     OR position('current_user' IN b1) > 0 OR position('current_user' IN b2) > 0 THEN
    RAISE EXCEPTION '0262: the admin realm must be read from session_user, never current_user (G2-F7)';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_trigger t JOIN pg_proc p ON p.oid = t.tgfoid
                  WHERE t.tgname = 'trg_utr_no_support_desk_role' AND t.tgrelid = 'user_tenant_roles'::regclass
                    AND p.proname = 'user_tenant_roles_no_support_desk' AND NOT t.tgisinternal AND t.tgenabled = 'O')
     OR NOT EXISTS (SELECT 1 FROM pg_trigger t JOIN pg_proc p ON p.oid = t.tgfoid
                  WHERE t.tgname = 'trg_spo_desk_keys_are_platform' AND t.tgrelid = 'staff_permission_overrides'::regclass
                    AND p.proname = 'staff_overrides_no_desk_keys' AND NOT t.tgisinternal AND t.tgenabled = 'O') THEN
    RAISE EXCEPTION '0262: a FOLLOW-2a trigger does not bind its function';
  END IF;
  IF 'trg_spo_desk_keys_are_platform' >= 'trg_spo_gate' COLLATE "C" THEN
    RAISE EXCEPTION '0262: the desk-key refusal must sort before trg_spo_gate so it fires first';
  END IF;
END $$;

DO $$
DECLARE seats int; overrides int;
BEGIN
  SELECT count(*) INTO seats FROM user_tenant_roles utr JOIN roles r ON r.id = utr.role_id
   WHERE r.code = 'support_agent' AND utr.tenant_id IS NOT NULL AND utr.is_active AND utr.deleted_at IS NULL;
  SELECT count(*) INTO overrides FROM staff_permission_overrides o
   WHERE o.permission_code IN ('dispute.resolve', 'order.refund', 'review.moderate') AND o.is_granted AND o.revoked_at IS NULL;
  RAISE NOTICE '0262 (FOLLOW-2a): % active tenant support_agent seat(s) and % live override grant(s) of dispute.resolve / order.refund / review.moderate exist and are LEFT AS THEY ARE (no production database exists). From now on only the admin realm seats or grants them.',
    seats, overrides;
END $$;
