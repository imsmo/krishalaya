// modules/identity/domain/support-desk.ts · PC-56 FOLLOW-2a · THE DESK BELONGS TO THE PLATFORM.
// F8-Q1 = A, F8-Q2 = yes (lead-applied 2026-12-05 under the founder's standing mandate; his to confirm or reopen): the role
// `support_agent` — the "platform support desk" 0217/0218 describe, holding `dispute.resolve`, `order.refund` and
// `review.moderate` — is FROZEN in the tenant realm. No tenant door seats it (team invite, team add-directly, role assign,
// role approve) and no per-person override hands out its three keys. Refused by name (`SUPPORT_DESK_IS_PLATFORM`) BEFORE the
// idempotency record and the unit of work. The database is the wall (0262 `trg_utr_no_support_desk_role`,
// `trg_spo_desk_keys_are_platform`); this only says it before the write. Desk agents are seated from the admin realm only
// (ops/runbooks/support-desk-seating.md). A DENY override of a key and every revoke stay allowed (taking away is the refusing
// direction). Existing seats and overrides are left as they are.
import { swcRefused } from './swc.errors';

/** The frozen role's code (seed core/0004:17; 0262 matches `roles.code` on the same literal). */
export const PLATFORM_DESK_ROLE_CODE = 'support_agent';
/** The desk's trust keys — the only ones support_agent holds that tenant_admin lacks (survey_follow2 §1; 0262 lists the same three). */
export const PLATFORM_DESK_KEYS: ReadonlySet<string> = new Set(['dispute.resolve', 'order.refund', 'review.moderate']);
export const SUPPORT_DESK_REFUSAL = 'SUPPORT_DESK_IS_PLATFORM';

export function isPlatformDeskRole(roleCode: string | null | undefined): boolean {
  return roleCode === PLATFORM_DESK_ROLE_CODE;
}

export function isPlatformDeskKey(permissionCode: string | null | undefined): boolean {
  return typeof permissionCode === 'string' && PLATFORM_DESK_KEYS.has(permissionCode);
}

/** Throws the named refusal for the platform desk role; anything else passes. */
export function refusePlatformDeskRole(roleCode: string | null | undefined): void {
  if (isPlatformDeskRole(roleCode)) throw swcRefused(SUPPORT_DESK_REFUSAL, { roleCode });
}

/** Throws the named refusal for a GRANT of a desk key; a deny (isGranted = false) passes. */
export function refusePlatformDeskKeyGrant(permissionCode: string | null | undefined, isGranted: boolean): void {
  if (isGranted && isPlatformDeskKey(permissionCode)) throw swcRefused(SUPPORT_DESK_REFUSAL, { permission: permissionCode });
}

/** The staff roles a tenant may hand out — the platform desk role never among them (the web-tenant pickers read this list). */
export function tenantSeatableStaffRoles(codes: readonly string[]): string[] {
  return codes.filter((c) => !isPlatformDeskRole(c));
}
