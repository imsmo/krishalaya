// test/helpers/bank-verified.ts · PC-56 KYC-1b (lead QA). Since 0255 a bank account can pass the payout gate only through its own ₹1 check
// (bank_account_validations in the matching state — the trigger refuses a bare 'match'). Fixtures that need a verified account call this:
// it records a sandbox check born 'created', moves it to 'verified' (the only legal path), then points the account at it.
import type { Pool } from 'pg';

export async function markBankVerified(admin: Pool, bankAccountId: string, tenantId: string): Promise<string> {
  const acct = (await admin.query(`SELECT user_id, COALESCE(created_by, user_id) AS requested_by FROM bank_accounts WHERE id = $1`, [bankAccountId])).rows[0];
  if (!acct) throw new Error(`markBankVerified: no bank account ${bankAccountId}`);
  const v = (await admin.query(
    `INSERT INTO bank_account_validations (tenant_id, bank_account_id, user_id, requested_by, provider_code, budget_day, status, amount_paise)
     VALUES ($1, $2, $3, $4, 'sandbox', (now() AT TIME ZONE 'Asia/Kolkata')::date, 'created', 100) RETURNING id`,
    [tenantId, bankAccountId, acct.user_id, acct.requested_by])).rows[0].id as string;
  await admin.query(`UPDATE bank_account_validations SET status = 'verified', account_status = 'active', name_match = true, completed_at = now() WHERE id = $1`, [v]);
  await admin.query(`UPDATE bank_accounts SET penny_validation_id = $2, penny_name_result = 'match', penny_verified_at = now() WHERE id = $1`, [bankAccountId, v]);
  return v;
}
