// test/helpers/kyc1a.ts · PC-56 KYC-1a · fixtures for the honest-KYC rules. Synthetic values only (the UIDAI sample test number's last
// four, a made-up consent) — no real person, number or place.
//   • `allowFlags` — the KYC flags ship OFF (0254 + seed core/0009). A spec whose SUBJECT is the eKYC path turns `kyc_ekyc` ON for ITS
//     OWN tenants only (an allow-list: `rules.tenant_ids`, rollout 0) and puts the row back in afterAll. Same pattern as
//     `delivery-channels.ts` (NOTIFY-1a). Call BEFORE the spec's FlagsService first reads the flag (it caches).
//   • `grantKycConsent` — the person agreed to the KYC notice (purpose `kyc_identity_verification`); an eKYC start needs it.
//   • `addIdentityEvidence` — a verified eKYC identity document (as EkycService.verify writes it: no image, last four only, no
//     reviewer). Since 0254 (D-4) a FARMER is verified on a land record AND an identity, so a spec whose farmer must be paid needs both.
//   • `addVerifiedDocument` — a desk-verified document as history (a document is born pending; the fixture writes the outcome with the
//     guard triggers off for ITS OWN transaction only — the same device tenant9a's `lapsedVerified` uses).
import type { Pool } from 'pg';

export const KYC_CONSENT_PURPOSE = 'kyc_identity_verification';

/** Allow-list `keys` for `tenantIds`; returns the restore. */
export async function allowFlags(admin: Pool, tenantIds: string[], keys: string[]): Promise<() => Promise<void>> {
  const before = (await admin.query(`SELECT key, is_enabled, rollout_pct, rules FROM feature_flags WHERE key = ANY($1::text[])`, [keys])).rows;
  for (const key of keys) {
    await admin.query(
      `INSERT INTO feature_flags (key, description, is_enabled, rollout_pct, rules) VALUES ($1, 'test allow-list', true, 0, $2::jsonb)
       ON CONFLICT (key) DO UPDATE SET is_enabled = true, rollout_pct = 0, rules = EXCLUDED.rules`,
      [key, JSON.stringify({ tenant_ids: tenantIds })]);
  }
  return async () => {
    for (const r of before) {
      await admin.query(`UPDATE feature_flags SET is_enabled = $2, rollout_pct = $3, rules = $4::jsonb WHERE key = $1`, [r.key, r.is_enabled, r.rollout_pct, JSON.stringify(r.rules ?? {})]);
    }
  };
}

/** Record a KYC consent decision for `userId` (granted by default); returns the consents row id. */
export async function grantKycConsent(admin: Pool, userId: string, granted = true): Promise<string> {
  const r = await admin.query(
    `INSERT INTO consents (user_id, purpose_code, version, granted, channel) VALUES ($1, $2, 'v1', $3, 'app') RETURNING id`,
    [userId, KYC_CONSENT_PURPOSE, granted]);
  return String(r.rows[0].id);
}

/** A verified eKYC identity (Aadhaar, last four only, no image, no reviewer) for `userId` in `tenantId`; returns its id. */
export async function addIdentityEvidence(admin: Pool, tenantId: string, userId: string): Promise<string> {
  const r = await admin.query(
    `INSERT INTO kyc_documents (tenant_id, subject_kind, user_id, doc_type_id, doc_type_code, doc_no_masked, status, verify_method, reviewed_at, submitted_by, last_decision)
     SELECT $1, 'user', $2, lv.id, 'aadhaar', 'XXXXXXXX0019', 'verified', 'ekyc:sandbox', now(), $2, 'verify'
       FROM lookup_values lv WHERE lv.type_code = 'doc_type' AND lv.code = 'aadhaar' AND lv.tenant_id IS NULL ORDER BY lv.created_at LIMIT 1
     RETURNING id`, [tenantId, userId]);
  return String(r.rows[0].id);
}

/** A desk-verified document of `code` (e.g. 'land_record') for `userId`, decided by `reviewerId`; returns its id. */
export async function addVerifiedDocument(admin: Pool, tenantId: string, userId: string, code: string, reviewerId: string): Promise<string> {
  const c = await admin.connect();
  try {
    await c.query('BEGIN'); await c.query(`SET LOCAL session_replication_role = replica`);
    const id = (await c.query(
      `INSERT INTO kyc_documents (tenant_id, subject_kind, user_id, doc_type_id, doc_type_code, status, verify_method, reviewed_by, reviewed_at, submitted_by, last_decision)
       SELECT $1, 'user', $2, lv.id, $3::text, 'verified', 'manual', $4, now(), $2, 'verify'
         FROM lookup_values lv WHERE lv.type_code = 'doc_type' AND lv.code = $3::text AND lv.tenant_id IS NULL ORDER BY lv.created_at LIMIT 1 RETURNING id`,
      [tenantId, userId, code, reviewerId])).rows[0].id;
    await c.query('COMMIT');
    return String(id);
  } catch (e) { await c.query('ROLLBACK'); throw e; } finally { c.release(); }
}
