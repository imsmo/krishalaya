-- ==================================================================================================================
-- MIGRATION 0279 — PC-56 FOLLOW-24 D-1 · THE PLATFORM DASHBOARD COUNTS PAYOUTS FOR REAL (F23-4).
-- (Brief `wave-reports/brief_follow24.md`; the survey is `build_follow24_notes.md` §0. Lead-applied as product owner under the founder's
-- 2026-12-06 delegation; his to confirm or reopen.)
--
-- **MONEY-ADJACENT — LAW 9, ON THE FOUNDER'S LIST (the lead signs).** A read-only aggregate. No money moves; no table, column, CHECK,
-- trigger, policy, flag or table grant changes. One SECURITY DEFINER function, EXECUTE to kv_admin alone.
--
-- WHY (the survey, on a fresh database): W001's "Payout success (24h)" tile (admin-api ReportsPlaneRepository.payoutOutcomes) read
--   `payouts` as kv_admin with no app.tenant_id. kv_admin has no BYPASSRLS and `payouts` is FORCE RLS (tenant_isolation_payouts), so the
--   read saw NO row: eight payouts across two tenants counted 0 / 0 / 0 / 0 and 0 reversed. No existing definer serves the figure (the only
--   payouts-reading definer kv_admin may run is 0272's platform_payout_batch_summary(), which counts BATCHES and queued money).
--
-- 279.1  platform_payout_status_counts(p_since timestamptz): over payouts created at or after p_since, ONE ROW PER CURRENCY with the counts of
--        queued, processing, success, failed, cancelled, and the `reversed` rows split by apps/api's display rule (payoutDisplay):
--          reversed_money_returned  — a reversed MEMBER WITHDRAWAL (its reservation was inverted: the money came back to the wallet);
--          not_paid                 — every other reversed payout (loan disbursement, co-op run line, unidentified: never paid, nothing
--                                     came back).
--        The producer is computed by a CASE that MIRRORS `producerOf` (payments/domain/payout-settlement.ts) branch for branch, in the same
--        order, over the same durable columns:
--          member_withdrawal  idempotency_key = 'payout:' || id  AND ledger_txn_id IS NOT NULL AND user_id IS NOT NULL
--          loan_disbursement  key ~* ^loan-disb:<uuid>:<uuid>$ AND reference_type = 'loan_application' AND lower(<2nd uuid>) = reference_id
--          coop_run           key ~* ^coop-run:<uuid>:<uuid>$  AND reference_type = 'coop_payout_run' AND lower(<1st uuid>) = reference_id
--                                                             AND lower(<2nd uuid>) = user_id
--          unidentified       everything else
--        (JS `===` on the key is a byte compare, as is text `=` here; the JS regexes carry the `i` flag, as `~*` does; `same()` lower-cases
--        both sides and is false on a null, as `lower(..) = uuid::text` is — a uuid's text is already lower case.) A unit spec pins this
--        CASE against the api's function, and an integration spec checks one row per producer against payoutDisplay.
--        NO tenant id, user, payee, bank account or amount column: the existing tile shows counts only, so the result is counts only
--        (279.2 asserts the exact signature). The window has no upper bound: the dashboard's window ends at the read.
--        LANGUAGE sql STABLE STRICT SECURITY DEFINER SET search_path = public, pg_temp. REVOKE ALL FROM PUBLIC; EXECUTE to kv_admin ONLY.
--        OWNER: like 0272's platform_payout_batch_summary() (and 0231 / 0232's definers) it reads the FORCE-RLS `payouts` as the MIGRATION
--        OWNER, so it sees every tenant only where that owner bypasses RLS (a superuser or BYPASSRLS owner, as on every database these
--        migrations have run on) — the standing PARTNER-0 owner question, unchanged. kv_admin's own SELECT on `payouts` is unchanged and
--        still sees no row without app.tenant_id: no policy is added.
-- 279.2  SELF-CHECK (DO-block): STABLE SECURITY DEFINER with search_path pinned; owned by the migration owner; PUBLIC cannot execute it and
--        kv_admin can; no other app role can; the argument list is exactly (p_since timestamptz); the result is exactly the eight named
--        columns and none of them names a tenant, user, payee, bank, account or amount; no policy on payouts names kv_admin.
--
-- admin-api (same wave): the tile reads this function, and every read writes one admin audit row (`payout.status_counts_read`, the R-2
--   pattern of FOLLOW-15/16) naming the operator, the IP and the counts shown.
--
-- Runner: db/scripts/migrate.js wraps this file in ONE transaction and records it in schema_migrations.
-- NEVER edit an applied migration — add a new numbered one. (0001–0278 are applied; nothing here edits them.)
--
-- REVERSAL (hand-run): DROP FUNCTION platform_payout_status_counts(timestamptz);
--   (the tile then fails its read; revert admin-api ReportsPlaneRepository.payoutOutcomes with it).
-- ==================================================================================================================

-- ------------------------------------------------------------------------------------------------------------------
-- 279.1  THE PLATFORM COUNTS PAYOUTS — aggregates only, per currency
-- ------------------------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION platform_payout_status_counts(p_since timestamptz)
RETURNS TABLE (currency_code char(3), queued bigint, processing bigint, success bigint, failed bigint, cancelled bigint,
               reversed_money_returned bigint, not_paid bigint)
LANGUAGE sql STABLE STRICT SECURITY DEFINER SET search_path = public, pg_temp AS $$
  WITH classified AS (
    SELECT p.currency_code, p.status,
           CASE
             WHEN p.idempotency_key = 'payout:' || p.id::text AND p.ledger_txn_id IS NOT NULL AND p.user_id IS NOT NULL
               THEN 'member_withdrawal'
             WHEN p.idempotency_key ~* '^loan-disb:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                  AND p.reference_type = 'loan_application' AND lower(split_part(p.idempotency_key, ':', 3)) = p.reference_id::text
               THEN 'loan_disbursement'
             WHEN p.idempotency_key ~* '^coop-run:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                  AND p.reference_type = 'coop_payout_run' AND lower(split_part(p.idempotency_key, ':', 2)) = p.reference_id::text
                  AND lower(split_part(p.idempotency_key, ':', 3)) = p.user_id::text
               THEN 'coop_run'
             ELSE 'unidentified'
           END AS producer
      FROM public.payouts p
     WHERE p.created_at >= p_since)
  SELECT c.currency_code,
         count(*) FILTER (WHERE c.status = 'queued')                                             AS queued,
         count(*) FILTER (WHERE c.status = 'processing')                                         AS processing,
         count(*) FILTER (WHERE c.status = 'success')                                            AS success,
         count(*) FILTER (WHERE c.status = 'failed')                                             AS failed,
         count(*) FILTER (WHERE c.status = 'cancelled')                                          AS cancelled,
         count(*) FILTER (WHERE c.status = 'reversed' AND c.producer = 'member_withdrawal')      AS reversed_money_returned,
         count(*) FILTER (WHERE c.status = 'reversed' AND c.producer <> 'member_withdrawal')     AS not_paid
    FROM classified c
   GROUP BY c.currency_code
   ORDER BY c.currency_code
$$;
REVOKE ALL ON FUNCTION platform_payout_status_counts(timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform_payout_status_counts(timestamptz) TO kv_admin;
COMMENT ON FUNCTION platform_payout_status_counts(timestamptz) IS
  'PC-56 FOLLOW-24 D-1 (0279): the platform dashboard''s payout counts — per currency, over payouts created at or after p_since: queued, processing, success, failed, cancelled, and reversed split by apps/api payoutDisplay into reversed_money_returned (a member withdrawal) and not_paid (everything else). Counts only: no tenant, user, payee, bank or amount. EXECUTE: kv_admin only; every call is audited by admin-api (payout.status_counts_read).';

-- ------------------------------------------------------------------------------------------------------------------
-- 279.2  SELF-CHECK
-- ------------------------------------------------------------------------------------------------------------------
DO $$
DECLARE
  fn  regprocedure := 'platform_payout_status_counts(timestamptz)'::regprocedure;
  got text[];
  r   text;
BEGIN
  -- the definer: STABLE, SECURITY DEFINER, search_path pinned, owned by the role running the migrations
  IF NOT EXISTS (SELECT 1 FROM pg_proc WHERE oid = fn AND prosecdef AND provolatile = 's' AND proisstrict
                  AND proconfig @> ARRAY['search_path=public, pg_temp'] AND proowner = (SELECT oid FROM pg_roles WHERE rolname = current_user)) THEN
    RAISE EXCEPTION '0279: platform_payout_status_counts() is not a STABLE STRICT SECURITY DEFINER with search_path pinned, owned by the migration owner';
  END IF;

  -- the grants: PUBLIC cannot run it, kv_admin alone can
  IF has_function_privilege('public', fn, 'EXECUTE') OR EXISTS (SELECT 1 FROM pg_proc p, aclexplode(p.proacl) a
                                                                 WHERE p.oid = fn AND a.grantee = 0 AND a.privilege_type = 'EXECUTE') THEN
    RAISE EXCEPTION '0279: PUBLIC may execute platform_payout_status_counts()';
  END IF;
  IF NOT has_function_privilege('kv_admin', fn, 'EXECUTE') THEN
    RAISE EXCEPTION '0279: kv_admin may not execute platform_payout_status_counts()';
  END IF;
  FOREACH r IN ARRAY ARRAY['kv_app', 'kv_relay', 'kv_wallet', 'kv_readonly', 'kv_partner', 'kv_gov', 'kv_ingest'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) AND has_function_privilege(r, fn, 'EXECUTE') THEN
      RAISE EXCEPTION '0279: % may execute platform_payout_status_counts()', r;
    END IF;
  END LOOP;

  -- the signature: one input, p_since timestamptz; the result is exactly the eight named count columns — no PII, no amount
  SELECT array_agg(n || ':' || m || ':' || format_type(t, NULL) ORDER BY o) INTO got FROM (
    SELECT x.n, x.m, x.t, x.o FROM pg_proc p,
           unnest(p.proargnames, p.proargmodes::text[], p.proallargtypes) WITH ORDINALITY AS x(n, m, t, o)
     WHERE p.oid = fn) s;
  IF got IS DISTINCT FROM ARRAY['p_since:i:timestamp with time zone', 'currency_code:t:character', 'queued:t:bigint',
                                'processing:t:bigint', 'success:t:bigint', 'failed:t:bigint', 'cancelled:t:bigint',
                                'reversed_money_returned:t:bigint', 'not_paid:t:bigint'] THEN
    RAISE EXCEPTION '0279: platform_payout_status_counts() signature is % — counts only, exactly (p_since) -> the eight named columns', got;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_proc p, unnest(p.proargnames, p.proargmodes::text[]) AS x(n, m)
              WHERE p.oid = fn AND x.m = 't' AND x.n ~* '(tenant|user|payee|bank|account|vault|phone|name|amount|minor|key|ledger|reference)') THEN
    RAISE EXCEPTION '0279: platform_payout_status_counts() returns a tenant / person / bank / amount column';
  END IF;

  -- no RLS policy lets kv_admin read payout rows across tenants (aggregates only, through the definer)
  IF EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'payouts'
              AND ('kv_admin' = ANY (roles) OR qual ILIKE '%kv_admin%')) THEN
    RAISE EXCEPTION '0279: a policy on payouts names kv_admin';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'kv_admin' AND (rolbypassrls OR rolsuper)) THEN
    RAISE EXCEPTION '0279: kv_admin bypasses RLS';
  END IF;
END $$;
