// modules/payments/repositories/payout-owner-recipients.repository.ts · PC-56 FOLLOW-22 N-1 — WHO A PAYOUT OWNER NOTICE IS FOR (F21-4).
//
// A NOTICE read, not a money read: it decides who is TOLD that a loan / co-op payout could not be completed. It lives in its own file, apart
// from payout.repository.ts, on purpose: TENANT-1b-2 pins that the money-out path (payout.service / payout.repository / payout-kyc) knows
// nothing of member suspensions ("suspension never confiscates"). Telling people is not paying them, and a suspended member is not told.
// One statement per rule, run on the settling transaction's client (kv_app, RLS on).
import { TxContext } from '../../../core/database/unit-of-work';
import { OwnerRecipientRule, MAX_OWNER_RECIPIENTS } from '../domain/payout-settlement';
import { memberSuspendedSql } from '../../../shared/sql/member-suspension.sql';
import { UNGRANTABLE_PERMISSIONS } from '../../../core/rbac/ungrantable';

/**
 * PC-56 FOLLOW-22 N-1 · THE PEOPLE A PAYOUT OWNER NOTICE IS FOR (F21-4). Read as kv_app inside the settling transaction (RLS on: this
 * tenant's rows only), and the tenant is ALSO named in every branch (`utr.tenant_id = $1`, `d.tenant_id = $1`) so the query is right
 * on its own, not only because RLS is on. Live members only: an active, undeleted role in the tenant and no open suspension.
 *   permission → the inverse of `RoleCacheService.resolveFromDb`, clause for clause, PER PERMISSION in `rule.codes` (PC-56 FOLLOW-23 N-1:
 *                a loan's rule is `payout.approve` OR `loan.manage`): role permissions ∪ live staff grants ∪ an active desk's permissions
 *                (never an ungrantable code), minus THAT permission's live staff denies — every CTE carries its `code`, and the deny is
 *                subtracted on (user, code), so a deny of `payout.approve` never hides a `loan.manage` holder (exactly as the guard would
 *                still admit them to the lending desk). Then the union over the codes, de-duplicated (one person is told once);
 *   role       → the holders of that role (the co-op's `tenant_admin`s).
 * Ordered by user id and bounded (`MAX_OWNER_RECIPIENTS`), so a re-delivery resolves the same list.
 */
export async function ownerReplanRecipients(tx: TxContext, tenantId: string, rule: OwnerRecipientRule): Promise<string[]> {
  if (rule.kind === 'role') {
    const r = await tx.query<{ user_id: string }>(
      `SELECT DISTINCT utr.user_id::text AS user_id
         FROM user_tenant_roles utr JOIN roles ro ON ro.id = utr.role_id
        WHERE utr.tenant_id = $1 AND ro.code = $2 AND utr.is_active AND utr.deleted_at IS NULL
          AND NOT ${memberSuspendedSql('$1', 'utr.user_id')}
        ORDER BY 1 LIMIT $3`, [tenantId, rule.code, MAX_OWNER_RECIPIENTS]);
    return r.rows.map((x) => x.user_id);
  }
  const r = await tx.query<{ user_id: string }>(
    `WITH active AS (
       SELECT utr.id AS utr_id, utr.role_id, utr.user_id
         FROM user_tenant_roles utr
        WHERE utr.tenant_id = $1 AND utr.is_active AND utr.deleted_at IS NULL
     ),
     base AS (
       SELECT a.user_id, rp.permission_code AS code
         FROM active a JOIN role_permissions rp ON rp.role_id = a.role_id WHERE rp.permission_code = ANY($2::text[])
     ),
     grants AS (
       SELECT a.user_id, spo.permission_code AS code FROM active a JOIN staff_permission_overrides spo ON spo.user_tenant_role_id = a.utr_id
        WHERE spo.permission_code = ANY($2::text[]) AND spo.is_granted AND spo.revoked_at IS NULL AND (spo.expires_at IS NULL OR spo.expires_at > now())
     ),
     denies AS (
       SELECT a.user_id, spo.permission_code AS code FROM active a JOIN staff_permission_overrides spo ON spo.user_tenant_role_id = a.utr_id
        WHERE spo.permission_code = ANY($2::text[]) AND NOT spo.is_granted AND spo.revoked_at IS NULL AND (spo.expires_at IS NULL OR spo.expires_at > now())
     ),
     desk AS (
       SELECT dm.user_id, dp.permission_code AS code
         FROM desk_members dm
         JOIN desks d ON d.id = dm.desk_id AND d.tenant_id = $1 AND d.status = 'active'
         JOIN desk_permissions dp ON dp.desk_id = d.id AND dp.removed_at IS NULL
        WHERE dm.tenant_id = $1 AND dm.removed_at IS NULL AND dp.permission_code = ANY($2::text[])
          AND NOT (dp.permission_code = ANY($3::text[]))
          AND EXISTS (SELECT 1 FROM active a WHERE a.user_id = dm.user_id)
     ),
     held AS (
       (SELECT user_id, code FROM base UNION SELECT user_id, code FROM grants UNION SELECT user_id, code FROM desk)
       EXCEPT
       SELECT user_id, code FROM denies
     )
     SELECT DISTINCT h.user_id::text AS user_id
       FROM held h
      WHERE NOT ${memberSuspendedSql('$1', 'h.user_id')}
      ORDER BY 1 LIMIT $4`, [tenantId, [...rule.codes], [...UNGRANTABLE_PERMISSIONS], MAX_OWNER_RECIPIENTS]);
  return r.rows.map((x) => x.user_id);
}
