// test/helpers/delivery-channels.ts · PC-56 NOTIFY-1a · the per-channel delivery switches (`notify_sms`, `notify_email`) ship OFF:
// with them OFF every SMS / email notice is written `suppressed · channel_off` and nothing is handed to a provider. A spec whose
// SUBJECT is the send path (what the provider got, `failed · no_template`, the delivery webhook, the held→released ladder) turns
// the channel ON for ITS OWN tenants only — an allow-list (`rules.tenant_ids`, rollout 0) — and puts the row back in afterAll.
import type { Pool } from 'pg';

/** Allow-list `keys` for `tenantIds`; returns the restore. Call BEFORE the spec's FlagsService first reads the flag (it caches). */
export async function allowDeliveryChannels(admin: Pool, tenantIds: string[], keys: Array<'notify_sms' | 'notify_email'> = ['notify_sms']): Promise<() => Promise<void>> {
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
