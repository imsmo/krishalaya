# Seating a platform support-desk agent in a tenant (PC-56 FOLLOW-2a, migration 0262)

**Why this exists.** `support_agent` holds the platform desk's three trust keys: `dispute.resolve`, `order.refund` and
`review.moderate`. It is the desk that decides a buyer's dispute against a seller, and it releases refunds. Under F8-Q1 = A
(lead-applied 2026-12-05; the founder may reopen) the desk belongs to the PLATFORM. No tenant door seats it:
- `POST /v1/team/invite` and `POST /v1/team/add-directly` refuse `SUPPORT_DESK_IS_PLATFORM`;
- `POST /v1/rbac/assignments` and approve refuse `SUPPORT_DESK_IS_PLATFORM`;
- per-person overrides that GRANT those keys refuse `SUPPORT_DESK_IS_PLATFORM`.

The database is the wall. `trg_utr_no_support_desk_role` and `trg_spo_desk_keys_are_platform` refuse every session whose
LOGIN (`session_user`) is not `kv_admin` or a superuser.

There is **no admin-api endpoint** yet. FOLLOW-3 owns an audited "seat a desk agent in tenant X" endpoint (FIDO2, step-up).
Until it lands, an agent is seated by this runbook only.

## Preconditions
1. Get a written request from the platform trust lead. It names the person (a platform employee, never a tenant's staff), the
   tenant, and the reason. File it in the ops ticket.
2. Get a second platform operator to read the SQL before it runs (two-person rule). Record their name in the ticket.
3. Check that the person already has a `users` row (they signed in once with their phone).

## Steps (as the `kv_admin` LOGIN — never through an app role, never inside a definer)
```sql
BEGIN;
-- 1. who and where (read; check the ticket matches)
SELECT u.id, u.full_name FROM users u WHERE u.phone = '<E.164 phone from the ticket>';
SELECT t.id, t.display_name FROM tenants t WHERE t.id = '<tenant id from the ticket>';
-- 2. seat (active, approved by the operator's own platform user id)
INSERT INTO user_tenant_roles (id, user_id, tenant_id, role_id, kyc_status, is_active, role_data, approved_by, approved_at, created_by)
SELECT uuid_generate_v7(), '<user id>', '<tenant id>', r.id, 'none', true, '{}'::jsonb, '<operator user id>', now(), '<operator user id>'
  FROM roles r WHERE r.code = 'support_agent';
-- 3. the record
INSERT INTO audit_log (tenant_id, actor_user_id, action, entity_type, entity_id, new_value, reason)
VALUES ('<tenant id>', '<operator user id>', 'platform.support_desk.seated', 'user', '<user id>',
        jsonb_build_object('roleCode', 'support_agent', 'ticket', '<ticket ref>', 'checker', '<second operator>'), '<reason from the ticket>');
COMMIT;
```
Check the `audit_log` column names against the live table before you run step 3. If they differ, STOP and fix this runbook.
Do not guess.

## Removing an agent
Any tenant administrator can remove the row with a reason (`DELETE /v1/rbac/assignments/:id`). The platform removes it the same
way, or as kv_admin by setting `is_active = false, revoked_at = now(), revoked_by = '<operator>', revoke_reason = '<reason>'`.
A removal is always allowed. Only seating is frozen.

## What NOT to do
- Never `SET ROLE kv_admin` from an app login. Never call a definer to do this. The wall reads `session_user` on purpose (REVIEW-1 G2-F7).
- Never grant the three keys by a per-person override from the tenant console: it is refused.
- Never switch on `disputes` or `dispute_refunds` as part of this runbook. Those are separate founder decisions.
