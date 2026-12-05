-- ==================================================================================================================
-- MIGRATION 0261 — PC-56 HARDEN-1b · DEFINERS, ERASURE AND CONSENT TRUST NO ONE (the partition definers are the owner's again; every
-- definer searches pg_temp last; an erasure request row cannot be rewritten under the executor; money owed blocks an erasure; the
-- consent the partner oracle trusts is locked; the leftover app-role writes with no writer are revoked).
-- Runner: db/scripts/migrate.js wraps this file in ONE transaction and records it in schema_migrations.
-- NEVER edit an applied migration — add a new numbered one. (0001–0260 are applied; nothing here edits them. 261.1 and 261.3 RE-CREATE
-- live functions after asserting their live body is the one this file was written against — the 0257/0260 body-guard pattern.)
-- REFUSING DIRECTION ONLY: every statement below removes a power or adds a refusal. NO money movement, NO ledger posting shape, NO flag,
-- NO widened grant, NO row rewritten.
-- LISTED FOR CODEOWNERS / THE FOUNDER'S REVIEW (Law 9): it touches the privileges of ledger_entries partitions (through
-- ensure_partitions), bank_accounts and payout_batches, and the erasure blockers that guard money owed.
-- ==================================================================================================================
--
-- WHY (REVIEW-1, review1/00_INDEX.md; finding ids):
--   G3-F-01 (HIGH) sync_partition_rls, ensure_partitions, sync_partition_privileges: SECURITY DEFINER, EXECUTE for PUBLIC, and neither
--                  sync_* checks that the "child" is a partition of the "parent" — kv_app could mirror a writable table's grants onto
--                  ledger_entries. HARDEN-1a "Not done": a NEW ledger_entries partition had no TRUNCATE refusal of its own.
--   G1-F7 / G3-F-08 (MED) 37 public definers had `SET search_path = public` without pg_temp: a TEMP table shadowed a real one
--                  (G1 probe Q2: kv_payout_forget_close wrote false DPDP evidence from a temp payout_provider_erasures).
--   G3-F-02 (HIGH) / F-15  data_subject_requests: no RLS, no guard trigger, kv_app table-wide UPDATE (user_id, status, cooling_ends_at)
--                  while the irreversible erasure executor trusts the row.
--   G3-F-09 (MED)  money owed but not yet credited (a wage, ambassador or dividend run line) did not block an erasure.
--   G2-F2 (MED)    credit_score_consents (the partner consent oracle's evidence): no RLS, kv_app INSERT/UPDATE, kv_relay
--                  INSERT/UPDATE/DELETE, a NULL expires_at admits for ever.
--   G2-F14, G3-F-13, HARDEN-1a "Not done"  leftover writes with no writer (kv_admin on bank_accounts / payout_batches, kv_wallet on
--                  payout_batches, kv_relay on scheme_applications / scheme_application_events / ai_inferences / promotions).
--
-- THE SURVEY (wave-reports/build_harden1b_notes.md has the full tables):
--   ensure_partitions(): apps/worker ensure-partitions job, HOURLY, AS kv_relay (apps/worker/src/registry.ts; config.ts refuses any
--     other role) — the ONE runtime caller that is not the migration owner. db/scripts/ensure-partitions.js (deploy / CI): owner.
--     Migrations and specs: owner. sync_partition_rls / sync_partition_privileges: only ever called by ensure_partitions (as its
--     owner), by migrations and by owner-pool specs — nobody at runtime.
--   data_subject_requests writers: kv_app — DataSubjectRequestRepository.insert (id, user_id, request_type, status, cooling_ends_at),
--     .update (status, resolution, export_job_id, updated_at), DpdpErasureCoolingJob (status, updated_at); kv_relay — the worker's
--     dpdp-erasure-cooling job (status, updated_at); kv_admin — ComplianceRepository.updateDsr (status, resolution, export_media_id,
--     rejection_ground, acknowledged_at, scope_computed_at, updated_by, updated_at) and .countersignDsr (countersigned_by,
--     countersigned_at); the owner — the 0245/0256 definers (claim reads; block: status, blocked_reasons, blocked_at, erasure_attempts,
--     last_attempt_at, updated_at; execute: status, completed_at, erasure_summary, blocked_reasons, resolution, erasure_attempts,
--     last_attempt_at, updated_at). Nobody writes user_id, request_type, created_at or cooling_ends_at after INSERT.
--   credit_score_consents: NO code writer anywhere (P4-B6); its one reader is the partner_owns_application definer (owner).
--   leftover grants: no admin-api write of bank_accounts; admin-api writes payout_batches by UPDATE only; wallet-service / the
--     in-process wallet client never touch payout_batches; kv_relay writes ai_inferences by INSERT only (apps/ai-services
--     InferenceLogger connects as kv_relay) and locks promotions FOR UPDATE SKIP LOCKED (the two promotions cadence claims) — every
--     other write to those four tables runs through the request tier's UnitOfWork (kv_app).
--
-- WHAT IS TRUE AFTER THIS FILE:
--   261.1  sync_partition_privileges / sync_partition_rls re-created (body-guarded): they refuse (42501 PARTITION_SYNC_NOT_A_PARTITION)
--          unless the child is a partition of the parent (pg_inherits, parent relkind 'p'). ensure_partitions re-created (body-guarded):
--          p_months_ahead must be 0..24 (22023), and every partition of a parent that carries 0260's statement-level TRUNCATE refusal
--          gets the same trigger (new partitions included). Existing ledger_entries partitions are backfilled. EXECUTE FROM PUBLIC is
--          revoked on EVERY SECURITY DEFINER in public (the 3 procedures + 7 trigger functions — a trigger fires without its function's
--          EXECUTE, proven live); kv_relay keeps EXECUTE on ensure_partitions(integer) ONLY (the worker job). Asserted: no public
--          definer is executable by PUBLIC — exception list EMPTY.
--   261.2  data_subject_requests: trg_dsr_moves — user_id, request_type, created_at (and id) immutable; cooling_ends_at set once and never
--          moved earlier (nor cleared); status moves only along apps/api/src/modules/identity/domain/data-subject-request.entity.ts NEXT
--          (= apps/admin-api/.../compliance-ops/domain/dsr.state.ts TRANSITIONS + the executor moves its header names); completed and
--          rejected are terminal (and a completed request's completed_at / erasure_summary are final). Column grants per the survey;
--          ENABLE + FORCE RLS: kv_app sees a request of its own session's person or of a member of its tenant; kv_admin its realm;
--          kv_relay bypasses (the worker's cross-tenant cooling job and the relay's executor calls are unaffected).
--   261.3  kv_dsr_erasure_figures gains `pending_earnings`; kv_dsr_erasure_block knows it; kv_dsr_erasure_execute refuses by name
--          (55000 PENDING_EARNINGS) before its generic fail-closed check. Refusing only — no payout is invented.
--   261.4  credit_score_consents: ENABLE + FORCE RLS (kv_app reads its own session person's consents only); kv_relay and kv_app lose
--          their writes; kv_admin keeps SELECT only; trg_csc_expiry_required — a new or updated consent must carry expires_at (23514
--          CONSENT_EXPIRY_REQUIRED). Existing rows are not rewritten (the NOTICE counts the NULL ones).
--   261.5  leftover grants revoked (H-10 table in the notes); kv_relay keeps INSERT on the ai-services columns of ai_inferences and
--          UPDATE (updated_at) on promotions — the narrowest grant its FOR UPDATE claim needs.
--   261.6  every SECURITY DEFINER in public: ALTER … SET search_path = public, pg_temp (generated from pg_proc; bodies untouched).
--   261.7  self-assertions.   261.8  PREFLIGHT NOTICE (counts only; nothing rewritten).
--
-- HOW TO PROVE IT: the self-assertions below run inside this file; then
--   apps/api/src/__tests__/harden1b-definers-erasure-consent.integration.spec.ts and apps/api/src/__tests__/harden1b-0261.spec.ts, plus
--   the existing partition-rls-sync, ledger-privilege-boundary, dpdp1-erasure, kyc1c-erased-gone, relay-handlers-as-kv-relay,
--   store4a, partner0/1a/2c/4b/5c/6b and admin-api compliance-ops specs.
--
-- REVERSAL (hand-run, in this order): re-run 0078's sync_partition_privileges, 0203's sync_partition_rls and 0190's ensure_partitions
--   CREATE OR REPLACE blocks verbatim; GRANT EXECUTE ON the ten definers TO PUBLIC; re-run 0245's kv_dsr_erasure_figures /
--   kv_dsr_erasure_block blocks and 0256's executor injection on top of 0245's executor; DROP trg_dsr_moves, trg_csc_expiry_required,
--   the 0261 policies, DISABLE RLS on data_subject_requests and credit_score_consents; re-grant the "before" ACLs in
--   build_harden1b_notes.md; ALTER … SET search_path = public on the 37 definers listed there.
-- ==================================================================================================================

-- ------------------------------------------------------------------------------------------------------------------
-- 261.1  the partition definers are the owner's again (G3-F-01)
-- ------------------------------------------------------------------------------------------------------------------
-- Body guards: the live bodies must still be 0078's / 0203's / 0190's. If a later file changed one, this one would silently undo it.
DO $$
DECLARE priv text := pg_get_functiondef('sync_partition_privileges(text,text)'::regprocedure);
        rls text := pg_get_functiondef('sync_partition_rls(text,text)'::regprocedure);
        ens text := pg_get_functiondef('ensure_partitions(integer)'::regprocedure);
BEGIN
  IF position('[DEV-47 fix] column-level grants' IN priv) = 0
     OR position('EXECUTE format(''REVOKE ALL ON %I FROM %I'', p_child, role_name);' IN priv) = 0
     OR position('PARTITION_SYNC_NOT_A_PARTITION' IN priv) > 0 THEN
    RAISE EXCEPTION '0261: sync_partition_privileges() is no longer 0078''s body — re-derive 261.1 by hand';
  END IF;
  IF position('chi_ref := replace(chi_ident, ''\'', ''\\'') || ''.'';' IN rls) = 0
     OR position('IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = par) THEN RETURN; END IF;' IN rls) = 0
     OR position('PARTITION_SYNC_NOT_A_PARTITION' IN rls) > 0 THEN
    RAISE EXCEPTION '0261: sync_partition_rls() is no longer 0203''s body — re-derive 261.1 by hand';
  END IF;
  IF position('CALL sync_partition_rls(parent_bare, part_name);            -- PC-56 TENANT-12 (0190)' IN ens) = 0
     OR position('FOR i IN 0..(11 + p_months_ahead) LOOP' IN ens) = 0
     OR position('_no_truncate' IN ens) > 0 THEN
    RAISE EXCEPTION '0261: ensure_partitions() is no longer 0190''s body — re-derive 261.1 by hand';
  END IF;
END $$;

-- 0078's body, verbatim, behind one refusal: the child must be a partition of the parent.
CREATE OR REPLACE PROCEDURE sync_partition_privileges(p_parent text, p_child text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  role_name text;
  privs text[];
  col_privs record;
  roles text[] := ARRAY['kv_app', 'kv_wallet', 'kv_admin', 'kv_readonly', 'kv_ingest', 'kv_relay'];
BEGIN
  -- 0261 (HARDEN-1b, G3-F-01): mirror grants only from a partitioned parent onto ITS OWN partition — never between two arbitrary tables.
  IF NOT EXISTS (SELECT 1 FROM pg_inherits i
                   JOIN pg_class p ON p.oid = i.inhparent
                   JOIN pg_class c ON c.oid = i.inhrelid
                  WHERE p.relname = p_parent AND p.relnamespace = 'public'::regnamespace AND p.relkind = 'p'
                    AND c.relname = p_child AND c.relnamespace = 'public'::regnamespace AND c.relispartition) THEN
    RAISE EXCEPTION 'sync_partition_privileges: % is not a partition of % — PARTITION_SYNC_NOT_A_PARTITION (0261)', p_child, p_parent
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  FOREACH role_name IN ARRAY roles LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = role_name) THEN
      SELECT array_agg(DISTINCT privilege_type) INTO privs
      FROM information_schema.role_table_grants
      WHERE table_schema = 'public' AND table_name = p_parent AND grantee = role_name;

      EXECUTE format('REVOKE ALL ON %I FROM %I', p_child, role_name);
      IF privs IS NOT NULL THEN
        EXECUTE format('GRANT %s ON %I TO %I', array_to_string(privs, ', '), p_child, role_name);
      END IF;

      -- [DEV-47 fix] column-level grants (outbox_events.status/published_at, notifications.*,
      -- aeps_service_events.synced_at, milk_collections.milk_bill_id, ambassador_earnings.
      -- payout_id) never appear in role_table_grants -- table_privileges is table-wide only.
      -- Without this block a role's column-restricted UPDATE silently vanishes on every new
      -- partition. Only re-assert a column grant if the role doesn't ALREADY have that same
      -- privilege table-wide (avoids a redundant/conflicting narrower grant).
      FOR col_privs IN
        SELECT cp.privilege_type, array_agg(DISTINCT cp.column_name ORDER BY cp.column_name) AS cols
        FROM information_schema.column_privileges cp
        WHERE cp.table_schema = 'public' AND cp.table_name = p_parent AND cp.grantee = role_name
        GROUP BY cp.privilege_type
      LOOP
        IF privs IS NULL OR NOT (col_privs.privilege_type = ANY (privs)) THEN
          EXECUTE format('GRANT %s (%s) ON %I TO %I', col_privs.privilege_type,
                          array_to_string(col_privs.cols, ', '), p_child, role_name);
        END IF;
      END LOOP;
    END IF;
  END LOOP;
END $$;

-- 0203's body, verbatim, behind the same refusal.
CREATE OR REPLACE PROCEDURE sync_partition_rls(p_parent text, p_child text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE par regclass := p_parent::regclass; chi regclass := p_child::regclass; pol record; roles text;
        par_ident text; chi_ident text; self_ref text; chi_ref text;
BEGIN
  -- 0261 (HARDEN-1b, G3-F-01): copy policies only from a partitioned parent onto ITS OWN partition — never onto an arbitrary table.
  IF NOT EXISTS (SELECT 1 FROM pg_inherits i JOIN pg_class p ON p.oid = i.inhparent
                  WHERE i.inhparent = par AND i.inhrelid = chi AND p.relkind = 'p') THEN
    RAISE EXCEPTION 'sync_partition_rls: % is not a partition of % — PARTITION_SYNC_NOT_A_PARTITION (0261)', p_child, p_parent
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = par) THEN RETURN; END IF;
  -- The bare relation names, printed as pg_get_expr prints a refname (quoted only when they must be).
  SELECT quote_ident(relname) INTO par_ident FROM pg_class WHERE oid = par;
  SELECT quote_ident(relname) INTO chi_ident FROM pg_class WHERE oid = chi;
  -- `\m<parent>\.` for a plain name; a quoted name starts with `"`, which is not a word character, so it is bounded by a
  -- look-behind instead. The name is regex-escaped; the replacement escapes `\` (the only special character there).
  self_ref := CASE WHEN par_ident = (SELECT relname FROM pg_class WHERE oid = par) THEN '\m' ELSE '(?<![[:alnum:]_$"])' END
              || regexp_replace(par_ident, '([][^$.*+?(){}|\\])', '\\\1', 'g') || '\.';
  chi_ref := replace(chi_ident, '\', '\\') || '.';
  EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', chi);
  IF (SELECT relforcerowsecurity FROM pg_class WHERE oid = par) THEN EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', chi); END IF;
  FOR pol IN SELECT * FROM pg_policy WHERE polrelid = par LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_policy WHERE polrelid = chi AND polname = pol.polname) THEN
      SELECT CASE WHEN pol.polroles = '{0}'::oid[] THEN 'public' ELSE string_agg(quote_ident(rolname), ', ') END
        INTO roles FROM pg_roles WHERE oid = ANY (pol.polroles);
      EXECUTE format('CREATE POLICY %I ON %s AS %s FOR %s TO %s%s%s', pol.polname, chi,
        CASE WHEN pol.polpermissive THEN 'PERMISSIVE' ELSE 'RESTRICTIVE' END,
        CASE pol.polcmd WHEN 'r' THEN 'SELECT' WHEN 'a' THEN 'INSERT' WHEN 'w' THEN 'UPDATE' WHEN 'd' THEN 'DELETE' ELSE 'ALL' END,
        COALESCE(roles, 'public'),
        CASE WHEN pol.polqual IS NOT NULL
             THEN ' USING (' || regexp_replace(pg_get_expr(pol.polqual, par), self_ref, chi_ref, 'g') || ')' ELSE '' END,
        CASE WHEN pol.polwithcheck IS NOT NULL
             THEN ' WITH CHECK (' || regexp_replace(pg_get_expr(pol.polwithcheck, par), self_ref, chi_ref, 'g') || ')' ELSE '' END);
    END IF;
  END LOOP;
END $$;

-- 0190's body, verbatim, plus (a) a bound on the runway kv_relay may ask for and (b) the TRUNCATE refusal follows the parent onto every
-- partition (HARDEN-1a C-11: a statement trigger on a partitioned parent is not cloned onto its partitions).
CREATE OR REPLACE PROCEDURE ensure_partitions(p_months_ahead integer DEFAULT 3)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE r record; m date; part_name text; parent_bare text; trunc_fn oid; ch record;
BEGIN
  -- 0261 (HARDEN-1b): kv_relay (the worker) may call this; it may not ask for an unbounded runway (every month is a table per parent).
  IF p_months_ahead IS NULL OR p_months_ahead < 0 OR p_months_ahead > 24 THEN
    RAISE EXCEPTION 'ensure_partitions: p_months_ahead must be 0..24 (got %) — ENSURE_PARTITIONS_RUNWAY_OUT_OF_RANGE (0261)', p_months_ahead
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  FOR r IN
    SELECT c.oid::regclass::text AS tbl,
           (SELECT attname FROM pg_attribute
             WHERE attrelid = c.oid
               AND attnum = (SELECT unnest(partattrs) FROM pg_partitioned_table WHERE partrelid = c.oid LIMIT 1)) AS keycol
    FROM pg_class c
    JOIN pg_partitioned_table pt ON pt.partrelid = c.oid
    WHERE c.relnamespace = 'public'::regnamespace
  LOOP
    parent_bare := replace(r.tbl, 'public.', '');
    FOR i IN 0..(11 + p_months_ahead) LOOP
      m := (date_trunc('month', now()) + (i || ' months')::interval)::date;
      part_name := parent_bare || '_' || to_char(m, 'YYYY_MM');
      EXECUTE format('CREATE TABLE IF NOT EXISTS %I PARTITION OF %s FOR VALUES FROM (%L) TO (%L);',
                     part_name, r.tbl, m, (m + interval '1 month')::date);
      CALL sync_partition_privileges(parent_bare, part_name);
      CALL sync_partition_rls(parent_bare, part_name);            -- PC-56 TENANT-12 (0190)
    END LOOP;
    part_name := parent_bare || '_default';
    EXECUTE format('CREATE TABLE IF NOT EXISTS %I PARTITION OF %s DEFAULT;', part_name, r.tbl);
    CALL sync_partition_privileges(parent_bare, part_name);
    CALL sync_partition_rls(parent_bare, part_name);              -- PC-56 TENANT-12 (0190)
    -- 0261 (HARDEN-1b, HARDEN-1a "Not done"): a parent that refuses TRUNCATE (0260's <parent>_no_truncate) passes the same refusal to
    -- EVERY partition that lacks it — the new ones made above included. Today that is ledger_entries.
    SELECT t.tgfoid INTO trunc_fn FROM pg_trigger t
     WHERE t.tgrelid = r.tbl::regclass AND t.tgname = parent_bare || '_no_truncate' AND (t.tgtype & 32) <> 0;
    IF trunc_fn IS NOT NULL THEN
      FOR ch IN SELECT c.oid, c.relname FROM pg_inherits i JOIN pg_class c ON c.oid = i.inhrelid
                 WHERE i.inhparent = r.tbl::regclass
                   AND NOT EXISTS (SELECT 1 FROM pg_trigger t WHERE t.tgrelid = c.oid AND t.tgfoid = trunc_fn AND (t.tgtype & 32) <> 0) LOOP
        EXECUTE format('CREATE TRIGGER %I BEFORE TRUNCATE ON %s FOR EACH STATEMENT EXECUTE FUNCTION %s()',
                       ch.relname || '_no_truncate', ch.oid::regclass, trunc_fn::regproc);
      END LOOP;
    END IF;
  END LOOP;
END $$;

-- Backfill: a ledger_entries partition created after 0260 (ensure-partitions runs after migrate on deploy) gets its refusal now.
DO $$
DECLARE ch record;
BEGIN
  FOR ch IN SELECT c.oid, c.relname FROM pg_inherits i JOIN pg_class c ON c.oid = i.inhrelid
             WHERE i.inhparent = 'ledger_entries'::regclass
               AND NOT EXISTS (SELECT 1 FROM pg_trigger t WHERE t.tgrelid = c.oid
                                 AND t.tgfoid = 'refuse_truncate_money_history()'::regprocedure AND (t.tgtype & 32) <> 0) LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE TRUNCATE ON %s FOR EACH STATEMENT EXECUTE FUNCTION refuse_truncate_money_history()',
                   ch.relname || '_no_truncate', ch.oid::regclass);
  END LOOP;
END $$;

-- No SECURITY DEFINER in public is executable by PUBLIC. Generated from the catalogue: the three partition procedures and the seven
-- trigger functions of 0201 / 0225 / 0226 (a trigger fires without its function's EXECUTE privilege — probed live, see the notes).
DO $$
DECLARE f record;
BEGIN
  FOR f IN SELECT p.oid::regprocedure AS sig, p.prokind FROM pg_proc p
            WHERE p.prosecdef AND p.pronamespace = 'public'::regnamespace
              AND (p.proacl IS NULL OR EXISTS (SELECT 1 FROM aclexplode(p.proacl) a WHERE a.grantee = 0 AND a.privilege_type = 'EXECUTE'))
  LOOP
    EXECUTE format('REVOKE EXECUTE ON %s %s FROM PUBLIC', CASE WHEN f.prokind = 'p' THEN 'PROCEDURE' ELSE 'FUNCTION' END, f.sig);
  END LOOP;
END $$;
-- KEPT, the one runtime caller that is not the owner: the worker's hourly ensure-partitions job (apps/worker, kv_relay).
GRANT EXECUTE ON PROCEDURE ensure_partitions(integer) TO kv_relay;

-- ------------------------------------------------------------------------------------------------------------------
-- 261.2  the erasure request row (G3-F-02, F-15)
-- ------------------------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION assert_dsr_moves() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE allowed boolean;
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
DROP TRIGGER IF EXISTS trg_dsr_moves ON data_subject_requests;
CREATE TRIGGER trg_dsr_moves
  BEFORE UPDATE ON data_subject_requests
  FOR EACH ROW
  EXECUTE FUNCTION assert_dsr_moves();

-- Grants: each role writes exactly the columns its code writes (the survey above). TRUNCATE, DELETE, REFERENCES, TRIGGER: nobody.
REVOKE ALL ON data_subject_requests FROM kv_app, kv_relay, kv_admin;
GRANT SELECT ON data_subject_requests TO kv_app, kv_relay, kv_admin;
GRANT INSERT (id, user_id, request_type, status, cooling_ends_at) ON data_subject_requests TO kv_app;
GRANT UPDATE (status, resolution, export_job_id, updated_at) ON data_subject_requests TO kv_app;
GRANT UPDATE (status, updated_at) ON data_subject_requests TO kv_relay;
GRANT UPDATE (status, resolution, export_media_id, rejection_ground, acknowledged_at, scope_computed_at, updated_by, updated_at,
              countersigned_by, countersigned_at) ON data_subject_requests TO kv_admin;

-- RLS. The table has no tenant_id (a person's request is global). kv_app sees a request when it is its own session's person's
-- (PrivacyService runs with app.user_id) or the person is a member of its tenant (the replica reads and the auditor counts run with
-- app.tenant_id only). kv_admin: its realm. kv_relay bypasses RLS (the worker's cross-tenant cooling job). The 0245/0256 definers run
-- as the owner (they already depend on the owner bypassing RLS — G2-F1 / R-3).
ALTER TABLE data_subject_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE data_subject_requests FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS dsr_own_or_member ON data_subject_requests;
CREATE POLICY dsr_own_or_member ON data_subject_requests FOR ALL TO kv_app
  USING (user_id = kv_session_user()
         OR EXISTS (SELECT 1 FROM user_tenant_roles utr WHERE utr.user_id = data_subject_requests.user_id AND utr.tenant_id = current_tenant_id()))
  WITH CHECK (user_id = kv_session_user()
         OR EXISTS (SELECT 1 FROM user_tenant_roles utr WHERE utr.user_id = data_subject_requests.user_id AND utr.tenant_id = current_tenant_id()));
DROP POLICY IF EXISTS dsr_admin_realm ON data_subject_requests;
CREATE POLICY dsr_admin_realm ON data_subject_requests FOR ALL TO kv_admin USING (true) WITH CHECK (true);

-- ------------------------------------------------------------------------------------------------------------------
-- 261.3  money owed blocks an erasure (G3-F-09) — refusing only; no payout is invented
-- ------------------------------------------------------------------------------------------------------------------
-- `pending_earnings` counts what is owed to the person and not yet in their wallet:
--   wage      a run line still on the retry ladder ('retrying'); a wage payout row awaiting the employer's top-up ('awaiting_topup' /
--             'partial', base or overtime) — the money a 'skipped_unfunded' line stands for; a day the employer confirmed that no
--             payout has paid yet (attendance_records.wage_payout_id IS NULL);
--   ambassador a line not yet paid in a run that is still open (prepared / confirmed / partially_paid / unfunded); an earning no line
--             has paid yet (ambassador_earnings.payout_id IS NULL);
--   dividend  a member a live co-op payout run (prepared / queued / executing) skipped for want of a bank account. (A member's queued
--             payout row is already `pending_payouts`.)
DO $inject$
DECLARE v_def text; v_new text; v_old text; v_add text;
BEGIN
  -- kv_dsr_erasure_figures (0245, live)
  v_def := pg_get_functiondef('kv_dsr_erasure_figures(uuid)'::regprocedure);
  IF position('pending_earnings' IN v_def) > 0 THEN RAISE EXCEPTION '0261: kv_dsr_erasure_figures already names pending_earnings — re-derive 261.3 by hand'; END IF;
  v_old := E'AND a.deleted_at IS NULL AND a.status IN (''requested'', ''active''))\n  );';
  IF (length(v_def) - length(replace(v_def, v_old, ''))) / length(v_old) <> 1 THEN
    RAISE EXCEPTION '0261: kv_dsr_erasure_figures no longer ends on 0245''s authority_membership clause — re-derive 261.3 by hand';
  END IF;
  v_add := E'AND a.deleted_at IS NULL AND a.status IN (''requested'', ''active'')),\n'
    || E'    -- 0261 (HARDEN-1b, G3-F-09): money owed to the person and not yet credited — PENDING_EARNINGS\n'
    || E'    ''pending_earnings'', (\n'
    || E'        (SELECT count(*) FROM labour_wage_run_lines l JOIN worker_profiles wp ON wp.id = l.worker_id\n'
    || E'          WHERE wp.user_id = p_user AND l.status = ''retrying'')\n'
    || E'      + (SELECT count(*) FROM labour_wage_payouts w\n'
    || E'          WHERE w.worker_user_id = p_user AND (w.status IN (''awaiting_topup'', ''partial'') OR w.ot_status = ''awaiting_topup''))\n'
    || E'      + (SELECT count(*) FROM attendance_records ar JOIN booking_assignments ba ON ba.id = ar.assignment_id AND ba.tenant_id = ar.tenant_id\n'
    || E'                                            JOIN worker_profiles wp ON wp.id = ba.worker_id\n'
    || E'          WHERE wp.user_id = p_user AND ar.confirmed_by_employer AND ar.wage_payout_id IS NULL)\n'
    || E'      + (SELECT count(*) FROM ambassador_payout_run_lines al JOIN ambassador_payout_runs ar ON ar.id = al.run_id\n'
    || E'          WHERE al.ambassador_user_id = p_user AND al.status <> ''paid''\n'
    || E'            AND ar.status IN (''prepared'', ''confirmed'', ''partially_paid'', ''unfunded''))\n'
    || E'      + (SELECT count(*) FROM ambassador_earnings ae JOIN ambassador_profiles ap ON ap.id = ae.ambassador_id\n'
    || E'          WHERE ap.user_id = p_user AND ae.payout_id IS NULL)\n'
    || E'      + (SELECT count(*) FROM coop_payout_runs cr\n'
    || E'          WHERE cr.status IN (''prepared'', ''queued'', ''executing'') AND cr.deleted_at IS NULL\n'
    || E'            AND cr.skipped_detail @> jsonb_build_array(jsonb_build_object(''userId'', p_user::text, ''reason'', ''skipped_no_bank_account''))))\n'
    || E'  );';
  v_new := replace(v_def, v_old, v_add);
  EXECUTE v_new;

  -- kv_dsr_erasure_block (0245, live): the reason the handler now names is a known one.
  v_def := pg_get_functiondef('kv_dsr_erasure_block(uuid,text[],uuid)'::regprocedure);
  v_old := E'''listings_under_auction'', ''sole_partner_admin'', ''authority_membership''];';
  IF position('pending_earnings' IN v_def) > 0 OR (length(v_def) - length(replace(v_def, v_old, ''))) / length(v_old) <> 1 THEN
    RAISE EXCEPTION '0261: kv_dsr_erasure_block no longer carries 0245''s v_known list — re-derive 261.3 by hand';
  END IF;
  EXECUTE replace(v_def, v_old, E'''listings_under_auction'', ''sole_partner_admin'', ''authority_membership'',\n                                   ''pending_earnings''];');

  -- kv_dsr_erasure_execute (0245 → 0256, live): the refusal BY NAME, before the generic fail-closed check.
  v_def := pg_get_functiondef('kv_dsr_erasure_execute(uuid,uuid)'::regprocedure);
  v_old := E'  v_fig := kv_dsr_erasure_figures(u);\n';
  IF position('PC-56 KYC-1c (0256)' IN v_def) = 0 OR position('PENDING_EARNINGS' IN v_def) > 0
     OR (length(v_def) - length(replace(v_def, v_old, ''))) / length(v_old) <> 1 THEN
    RAISE EXCEPTION '0261: kv_dsr_erasure_execute is no longer 0256''s body — re-derive 261.3 by hand';
  END IF;
  EXECUTE replace(v_def, v_old, v_old
    || E'  -- 0261 (HARDEN-1b, G3-F-09): money owed and not yet credited blocks the erasure, by name.\n'
    || E'  IF coalesce((v_fig->>''pending_earnings'')::bigint, 1) <> 0 THEN\n'
    || E'    RAISE EXCEPTION ''kv_dsr_erasure_execute: % is owed money not yet credited (wage, ambassador or dividend) — PENDING_EARNINGS (0261)'', p_dsr USING ERRCODE = ''55000'';\n'
    || E'  END IF;\n');

  IF position('''pending_earnings''' IN pg_get_functiondef('kv_dsr_erasure_figures(uuid)'::regprocedure)) = 0
     OR position('''pending_earnings''' IN pg_get_functiondef('kv_dsr_erasure_block(uuid,text[],uuid)'::regprocedure)) = 0
     OR position('PENDING_EARNINGS (0261)' IN pg_get_functiondef('kv_dsr_erasure_execute(uuid,uuid)'::regprocedure)) = 0
     OR position('PC-56 KYC-1c (0256)' IN pg_get_functiondef('kv_dsr_erasure_execute(uuid,uuid)'::regprocedure)) = 0 THEN
    RAISE EXCEPTION '0261: the pending_earnings blocker did not land in all three functions';
  END IF;
END
$inject$;

-- ------------------------------------------------------------------------------------------------------------------
-- 261.4  credit_score_consents is locked (G2-F2)
-- ------------------------------------------------------------------------------------------------------------------
ALTER TABLE credit_score_consents ENABLE ROW LEVEL SECURITY;
ALTER TABLE credit_score_consents FORCE ROW LEVEL SECURITY;
-- The one reader is the partner_owns_application definer (owner). No code reads it as an app role; a person may read their own.
DROP POLICY IF EXISTS csc_own_read ON credit_score_consents;
CREATE POLICY csc_own_read ON credit_score_consents FOR SELECT TO kv_app USING (user_id = kv_session_user());
-- No writer exists anywhere (P4-B6): the app roles lose their writes. (TRUNCATE ignores RLS, so kv_admin loses it too.)
REVOKE INSERT, UPDATE, DELETE ON credit_score_consents FROM kv_relay;
REVOKE INSERT, UPDATE ON credit_score_consents FROM kv_app;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON credit_score_consents FROM kv_admin;

-- Every NEW or changed consent carries an end date (founder Q4-A). A trigger rather than a NOT VALID CHECK: existing rows are not
-- rewritten, and an owner fixture can still plant a pre-0261 (NULL) row under session_replication_role = replica (notes, C-9).
CREATE OR REPLACE FUNCTION assert_credit_consent_expiry() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF NEW.expires_at IS NULL THEN
    RAISE EXCEPTION 'credit score consent %: expires_at is required — CONSENT_EXPIRY_REQUIRED (0261)', NEW.id
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS trg_csc_expiry_required ON credit_score_consents;
CREATE TRIGGER trg_csc_expiry_required
  BEFORE INSERT OR UPDATE OF expires_at ON credit_score_consents
  FOR EACH ROW
  EXECUTE FUNCTION assert_credit_consent_expiry();

-- ------------------------------------------------------------------------------------------------------------------
-- 261.5  leftover writes with no writer (HARDEN-1a "Not done", G2-F14, G3-F-13)
-- ------------------------------------------------------------------------------------------------------------------
REVOKE INSERT, UPDATE, DELETE, REFERENCES, TRIGGER ON bank_accounts FROM kv_admin;          -- admin-api reads only
REVOKE DELETE, REFERENCES, TRIGGER ON payout_batches FROM kv_admin;                         -- admin-api UPDATEs (approve/return/preflight)
REVOKE INSERT, UPDATE ON payout_batches FROM kv_wallet;                                     -- wallet-service never touches it
REVOKE INSERT, UPDATE, DELETE ON scheme_applications, scheme_application_events FROM kv_relay;   -- every writer is kv_app's UnitOfWork
REVOKE INSERT, UPDATE, DELETE ON ai_inferences FROM kv_relay;
-- KEPT, narrowest: apps/ai-services InferenceLogger (connects as kv_relay) inserts exactly these columns.
GRANT INSERT (tenant_id, model_id, subject_type, subject_id, input_ref, output, confidence, was_overridden, created_at) ON ai_inferences TO kv_relay;
REVOKE INSERT, UPDATE, DELETE ON promotions FROM kv_relay;
-- KEPT, narrowest: the two promotions cadence claims (kv_relay pool) lock rows FOR UPDATE SKIP LOCKED, which needs UPDATE on one column;
-- the writes themselves run through kv_app's UnitOfWork.
GRANT UPDATE (updated_at) ON promotions TO kv_relay;

-- The two partitioned ones: every partition mirrors its parent's narrowed ACL (the procedure ensure_partitions uses for new ones).
DO $$
DECLARE ch record;
BEGIN
  FOR ch IN SELECT p.relname AS parent, c.relname AS child FROM pg_inherits i
              JOIN pg_class p ON p.oid = i.inhparent JOIN pg_class c ON c.oid = i.inhrelid
             WHERE p.relname IN ('scheme_application_events', 'ai_inferences') AND p.relnamespace = 'public'::regnamespace
             ORDER BY 1, 2 LOOP
    CALL sync_partition_privileges(ch.parent, ch.child);
  END LOOP;
END $$;

-- ------------------------------------------------------------------------------------------------------------------
-- 261.6  every definer searches pg_temp LAST (G1-F7, G3-F-08) — ALTER, not re-create: bodies untouched
-- ------------------------------------------------------------------------------------------------------------------
DO $$
DECLARE f record;
BEGIN
  FOR f IN SELECT p.oid::regprocedure AS sig, p.prokind FROM pg_proc p
            WHERE p.prosecdef AND p.pronamespace = 'public'::regnamespace
              AND NOT (coalesce(p.proconfig, '{}') @> ARRAY['search_path=public, pg_temp'])
            ORDER BY 1
  LOOP
    EXECUTE format('ALTER %s %s SET search_path = public, pg_temp', CASE WHEN f.prokind = 'p' THEN 'PROCEDURE' ELSE 'FUNCTION' END, f.sig);
  END LOOP;
END $$;

-- ------------------------------------------------------------------------------------------------------------------
-- 261.7  Self-assertions, read back from the catalogue
-- ------------------------------------------------------------------------------------------------------------------
DO $$
DECLARE
  r text; got text; want text; bad text;
  -- The named exceptions to "no PUBLIC EXECUTE on a public definer": NONE.
  public_exec_exceptions text[] := ARRAY[]::text[];
BEGIN
  -- 261.1
  SELECT string_agg(p.oid::regprocedure::text, ', ') INTO bad FROM pg_proc p
   WHERE p.prosecdef AND p.pronamespace = 'public'::regnamespace
     AND (p.proacl IS NULL OR EXISTS (SELECT 1 FROM aclexplode(p.proacl) a WHERE a.grantee = 0 AND a.privilege_type = 'EXECUTE'))
     AND NOT (p.oid::regprocedure::text = ANY (public_exec_exceptions));
  IF bad IS NOT NULL THEN RAISE EXCEPTION '0261: SECURITY DEFINER(s) still executable by PUBLIC: %', bad; END IF;
  FOREACH r IN ARRAY ARRAY['kv_app', 'kv_relay', 'kv_admin', 'kv_partner', 'kv_wallet', 'kv_readonly', 'kv_ingest', 'kv_gov'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      IF has_function_privilege(r, 'sync_partition_privileges(text,text)', 'EXECUTE')
         OR has_function_privilege(r, 'sync_partition_rls(text,text)', 'EXECUTE')
         OR (r <> 'kv_relay' AND has_function_privilege(r, 'ensure_partitions(integer)', 'EXECUTE')) THEN
        RAISE EXCEPTION '0261: % may still execute a partition definer', r;
      END IF;
    END IF;
  END LOOP;
  IF NOT has_function_privilege('kv_relay', 'ensure_partitions(integer)', 'EXECUTE') THEN
    RAISE EXCEPTION '0261: kv_relay lost EXECUTE on ensure_partitions (the worker job needs it)';
  END IF;
  IF position('PARTITION_SYNC_NOT_A_PARTITION' IN pg_get_functiondef('sync_partition_privileges(text,text)'::regprocedure)) = 0
     OR position('PARTITION_SYNC_NOT_A_PARTITION' IN pg_get_functiondef('sync_partition_rls(text,text)'::regprocedure)) = 0
     OR position('_no_truncate' IN pg_get_functiondef('ensure_partitions(integer)'::regprocedure)) = 0 THEN
    RAISE EXCEPTION '0261: the partition definers did not land';
  END IF;
  SELECT string_agg(c.relname, ', ') INTO bad FROM pg_inherits i JOIN pg_class c ON c.oid = i.inhrelid
   WHERE i.inhparent = 'ledger_entries'::regclass
     AND NOT EXISTS (SELECT 1 FROM pg_trigger t WHERE t.tgrelid = c.oid AND t.tgfoid = 'refuse_truncate_money_history()'::regprocedure
                       AND (t.tgtype & 32) <> 0 AND (t.tgtype & 2) <> 0 AND (t.tgtype & 1) = 0);
  IF bad IS NOT NULL THEN RAISE EXCEPTION '0261: ledger_entries partition(s) without a TRUNCATE refusal: %', bad; END IF;

  -- 261.6: every public definer ends its search_path on pg_temp.
  SELECT string_agg(p.oid::regprocedure::text, ', ') INTO bad FROM pg_proc p
   WHERE p.prosecdef AND p.pronamespace = 'public'::regnamespace
     AND NOT EXISTS (SELECT 1 FROM unnest(coalesce(p.proconfig, '{}')) c WHERE c LIKE 'search_path=%' AND c ~ ',\s*pg_temp$');
  IF bad IS NOT NULL THEN RAISE EXCEPTION '0261: definer(s) without pg_temp last in search_path: %', bad; END IF;

  -- 261.2
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'trg_dsr_moves' AND tgrelid = 'data_subject_requests'::regclass
                   AND cardinality(tgattr::int2[]) = 0 AND (tgtype & 16) <> 0 AND (tgtype & 2) <> 0) THEN
    RAISE EXCEPTION '0261: trg_dsr_moves is not BEFORE UPDATE (all columns) on data_subject_requests';
  END IF;
  IF NOT (SELECT relrowsecurity AND relforcerowsecurity FROM pg_class WHERE oid = 'data_subject_requests'::regclass) THEN
    RAISE EXCEPTION '0261: data_subject_requests RLS is not enabled + forced';
  END IF;
  FOREACH r IN ARRAY ARRAY['kv_app', 'kv_relay', 'kv_admin', 'kv_readonly'] LOOP
    SELECT string_agg(a.attname, ',' ORDER BY a.attname) INTO got FROM pg_attribute a
     WHERE a.attrelid = 'data_subject_requests'::regclass AND a.attnum > 0 AND NOT a.attisdropped
       AND has_column_privilege(r, 'data_subject_requests', a.attname, 'UPDATE');
    want := CASE r
         WHEN 'kv_app' THEN 'export_job_id,resolution,status,updated_at'
         WHEN 'kv_relay' THEN 'status,updated_at'
         WHEN 'kv_admin' THEN 'acknowledged_at,countersigned_at,countersigned_by,export_media_id,rejection_ground,resolution,scope_computed_at,status,updated_at,updated_by'
         ELSE NULL END;
    IF got IS DISTINCT FROM want THEN
      RAISE EXCEPTION '0261: % UPDATE columns on data_subject_requests are [%]', r, got;
    END IF;
    IF has_any_column_privilege(r, 'data_subject_requests', 'UPDATE')
       AND (has_column_privilege(r, 'data_subject_requests', 'user_id', 'UPDATE') OR has_column_privilege(r, 'data_subject_requests', 'cooling_ends_at', 'UPDATE')) THEN
      RAISE EXCEPTION '0261: % may UPDATE user_id / cooling_ends_at', r;
    END IF;
    IF has_table_privilege(r, 'data_subject_requests', 'DELETE') OR has_table_privilege(r, 'data_subject_requests', 'TRUNCATE')
       OR (r <> 'kv_app' AND has_any_column_privilege(r, 'data_subject_requests', 'INSERT')) THEN
      RAISE EXCEPTION '0261: % still holds INSERT / DELETE / TRUNCATE on data_subject_requests', r;
    END IF;
  END LOOP;

  -- 261.4
  IF NOT (SELECT relrowsecurity AND relforcerowsecurity FROM pg_class WHERE oid = 'credit_score_consents'::regclass) THEN
    RAISE EXCEPTION '0261: credit_score_consents RLS is not enabled + forced';
  END IF;
  FOREACH r IN ARRAY ARRAY['kv_app', 'kv_relay', 'kv_admin', 'kv_partner', 'kv_readonly'] LOOP
    IF has_any_column_privilege(r, 'credit_score_consents', 'INSERT') OR has_any_column_privilege(r, 'credit_score_consents', 'UPDATE')
       OR has_table_privilege(r, 'credit_score_consents', 'DELETE') OR has_table_privilege(r, 'credit_score_consents', 'TRUNCATE') THEN
      RAISE EXCEPTION '0261: % may still write credit_score_consents', r;
    END IF;
  END LOOP;

  -- 261.5
  IF has_any_column_privilege('kv_admin', 'bank_accounts', 'INSERT') OR has_any_column_privilege('kv_admin', 'bank_accounts', 'UPDATE')
     OR has_table_privilege('kv_admin', 'bank_accounts', 'DELETE') OR has_table_privilege('kv_admin', 'bank_accounts', 'TRIGGER')
     OR has_any_column_privilege('kv_admin', 'bank_accounts', 'REFERENCES')
     OR has_table_privilege('kv_admin', 'payout_batches', 'DELETE') OR has_table_privilege('kv_admin', 'payout_batches', 'TRIGGER')
     OR has_any_column_privilege('kv_admin', 'payout_batches', 'REFERENCES')
     OR NOT has_table_privilege('kv_admin', 'payout_batches', 'UPDATE')
     OR has_any_column_privilege('kv_wallet', 'payout_batches', 'INSERT') OR has_any_column_privilege('kv_wallet', 'payout_batches', 'UPDATE') THEN
    RAISE EXCEPTION '0261: the bank_accounts / payout_batches leftovers are not exactly revoked';
  END IF;
  FOR r IN SELECT 'scheme_applications' UNION ALL SELECT 'scheme_application_events' UNION ALL SELECT 'ai_inferences' UNION ALL SELECT 'promotions'
           UNION ALL SELECT c.relname::text FROM pg_inherits i JOIN pg_class c ON c.oid = i.inhrelid
                      WHERE i.inhparent IN ('scheme_application_events'::regclass, 'ai_inferences'::regclass)
  LOOP
    IF has_table_privilege('kv_relay', r, 'DELETE')
       OR (r NOT LIKE 'ai_inferences%' AND has_any_column_privilege('kv_relay', r, 'INSERT'))
       OR (r <> 'promotions' AND has_any_column_privilege('kv_relay', r, 'UPDATE'))
       OR has_table_privilege('kv_relay', r, 'INSERT') OR has_table_privilege('kv_relay', r, 'UPDATE') THEN
      RAISE EXCEPTION '0261: kv_relay still holds a write on %', r;
    END IF;
  END LOOP;
  IF NOT has_column_privilege('kv_relay', 'ai_inferences', 'output', 'INSERT') OR NOT has_column_privilege('kv_relay', 'promotions', 'updated_at', 'UPDATE') THEN
    RAISE EXCEPTION '0261: kv_relay lost the two narrow grants its code needs (ai_inferences INSERT, promotions UPDATE(updated_at))';
  END IF;
END $$;

-- ------------------------------------------------------------------------------------------------------------------
-- 261.8  PREFLIGHT NOTICE — counts only; NOTHING rewritten
-- ------------------------------------------------------------------------------------------------------------------
DO $$
DECLARE n_open_erasure int; n_owed int; n_no_cooling int; n_csc_null int; n_csc int;
BEGIN
  SELECT count(*) INTO n_open_erasure FROM data_subject_requests WHERE request_type = 'erasure' AND status IN ('open', 'in_progress', 'blocked') AND deleted_at IS NULL;
  SELECT count(*) INTO n_owed FROM data_subject_requests d
   WHERE d.request_type = 'erasure' AND d.status IN ('open', 'in_progress', 'blocked') AND d.deleted_at IS NULL
     AND (kv_dsr_erasure_figures(d.user_id)->>'pending_earnings')::bigint > 0;
  SELECT count(*) INTO n_no_cooling FROM data_subject_requests WHERE request_type = 'erasure' AND cooling_ends_at IS NULL;
  SELECT count(*), count(*) FILTER (WHERE expires_at IS NULL) INTO n_csc, n_csc_null FROM credit_score_consents;
  RAISE NOTICE '0261 (HARDEN-1b): % open erasure request(s), % of them now blocked by pending_earnings; % erasure request(s) with no cooling_ends_at (the executor already refuses them); % credit score consent(s), % with no expires_at (kept as they are; the oracle''s reading of them is unchanged). Nothing rewritten.',
    n_open_erasure, n_owed, n_no_cooling, n_csc, n_csc_null;
END $$;
