// modules/identity/repositories/bank-validation.repository.ts · PC-56 KYC-1b · SQL for the ₹1 check's ledger (0255) and the bank account's
// name result. tenant_id in every query (Law 1; RLS is the net). NO column for — and no SELECT of — the bank's registered name: it is
// never stored. Status moves are decided by domain/bank-validation.state.ts; 0255's trigger refuses any other move underneath.
import { Injectable } from '@nestjs/common';
import { TxContext } from '../../../core/database/unit-of-work';
import { BankValidationStatus } from '../domain/bank-validation.state';

export interface BankValidationRow {
  id: string; tenantId: string; bankAccountId: string; userId: string | null; requestedBy: string; providerCode: string;
  providerRef: string | null; budgetDay: string; status: BankValidationStatus; accountStatus: string | null; nameMatch: boolean | null;
  nameMatchScore: number | null; nameRule: string | null; utr: string | null; failureReason: string | null; amountPaise: number;
  costPaise: number | null; reviewedBy: string | null; reviewedAt: Date | null; completedAt: Date | null; createdAt: Date; version: number;
}
const COLS = `id, tenant_id, bank_account_id, user_id, requested_by, provider_code, provider_ref, to_char(budget_day, 'YYYY-MM-DD') AS budget_day,
  status, account_status, name_match, name_match_score, name_rule, utr, failure_reason, amount_paise, cost_paise, reviewed_by, reviewed_at,
  completed_at, created_at, version`;
const toRow = (r: any): BankValidationRow => ({
  id: r.id, tenantId: r.tenant_id, bankAccountId: r.bank_account_id, userId: r.user_id ?? null, requestedBy: r.requested_by,
  providerCode: r.provider_code, providerRef: r.provider_ref ?? null, budgetDay: r.budget_day, status: r.status, accountStatus: r.account_status ?? null,
  nameMatch: r.name_match ?? null, nameMatchScore: r.name_match_score == null ? null : Number(r.name_match_score), nameRule: r.name_rule ?? null,
  utr: r.utr ?? null, failureReason: r.failure_reason ?? null, amountPaise: Number(r.amount_paise), costPaise: r.cost_paise == null ? null : Number(r.cost_paise),
  reviewedBy: r.reviewed_by ?? null, reviewedAt: r.reviewed_at ?? null, completedAt: r.completed_at ?? null, createdAt: r.created_at, version: Number(r.version),
});

export interface BankAccountGateRow {
  id: string; userId: string | null; accountKind: 'bank' | 'upi'; vaultRef: string; pennyVerifiedAt: Date | null; pennyNameResult: string | null;
  pennyValidationId: string | null; createdBy: string | null;
}

@Injectable()
export class BankValidationRepository {
  async accountForUpdate(tx: TxContext, bankAccountId: string): Promise<BankAccountGateRow | null> {
    const r = await tx.query(
      `SELECT id, user_id, account_kind, vault_ref, penny_verified_at, penny_name_result, penny_validation_id, created_by
         FROM bank_accounts WHERE id = $1 AND deleted_at IS NULL FOR UPDATE`, [bankAccountId]);
    const x = r.rows[0];
    return x ? { id: x.id, userId: x.user_id ?? null, accountKind: x.account_kind, vaultRef: x.vault_ref, pennyVerifiedAt: x.penny_verified_at ?? null,
      pennyNameResult: x.penny_name_result ?? null, pennyValidationId: x.penny_validation_id ?? null, createdBy: x.created_by ?? null } : null;
  }

  async forDay(tx: TxContext, tenantId: string, bankAccountId: string, day: string): Promise<BankValidationRow | null> {
    const r = await tx.query(`SELECT ${COLS} FROM bank_account_validations WHERE tenant_id = $1 AND bank_account_id = $2 AND budget_day = $3::date`, [tenantId, bankAccountId, day]);
    return r.rows[0] ? toRow(r.rows[0]) : null;
  }

  /** Insert the day's check, or return null when one already exists for (account, day) — the caller then reads that one. */
  async insertRequested(tx: TxContext, v: { id: string; tenantId: string; bankAccountId: string; userId: string | null; requestedBy: string;
    providerCode: string; budgetDay: string; amountPaise: number; costPaise: number | null }): Promise<boolean> {
    const r = await tx.query(
      `INSERT INTO bank_account_validations (id, tenant_id, bank_account_id, user_id, requested_by, provider_code, budget_day, status, amount_paise, cost_paise, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7::date,'requested',$8,$9,$5) ON CONFLICT (bank_account_id, budget_day) DO NOTHING RETURNING id`,
      [v.id, v.tenantId, v.bankAccountId, v.userId, v.requestedBy, v.providerCode, v.budgetDay, v.amountPaise, v.costPaise]);
    return (r.rowCount ?? 0) === 1;
  }

  async getForUpdate(tx: TxContext, tenantId: string, id: string): Promise<BankValidationRow | null> {
    const r = await tx.query(`SELECT ${COLS} FROM bank_account_validations WHERE tenant_id = $1 AND id = $2 FOR UPDATE`, [tenantId, id]);
    return r.rows[0] ? toRow(r.rows[0]) : null;
  }

  async get(tx: TxContext, tenantId: string, id: string): Promise<BankValidationRow | null> {
    const r = await tx.query(`SELECT ${COLS} FROM bank_account_validations WHERE tenant_id = $1 AND id = $2`, [tenantId, id]);
    return r.rows[0] ? toRow(r.rows[0]) : null;
  }

  async latestForAccount(tx: TxContext, tenantId: string, bankAccountId: string): Promise<BankValidationRow | null> {
    const r = await tx.query(`SELECT ${COLS} FROM bank_account_validations WHERE tenant_id = $1 AND bank_account_id = $2 ORDER BY created_at DESC LIMIT 1`, [tenantId, bankAccountId]);
    return r.rows[0] ? toRow(r.rows[0]) : null;
  }

  /** Apply a status move and the fields that come with it. Optimistic on `version`. */
  async update(tx: TxContext, v: { id: string; tenantId: string; version: number; status: BankValidationStatus; providerRef?: string | null;
    accountStatus?: string | null; nameMatch?: boolean | null; nameMatchScore?: number | null; nameRule?: string | null; utr?: string | null;
    failureReason?: string | null; completed?: boolean; reviewedBy?: string | null; reviewNote?: string | null }): Promise<boolean> {
    const r = await tx.query(
      `UPDATE bank_account_validations SET status = $4,
          provider_ref = COALESCE($5, provider_ref), account_status = COALESCE($6, account_status),
          name_match = COALESCE($7, name_match), name_match_score = COALESCE($8, name_match_score), name_rule = COALESCE($9, name_rule),
          utr = COALESCE($10, utr), failure_reason = COALESCE($11, failure_reason),
          completed_at = CASE WHEN $12 THEN COALESCE(completed_at, now()) ELSE completed_at END,
          reviewed_by = COALESCE($13, reviewed_by), reviewed_at = CASE WHEN $13::uuid IS NOT NULL THEN now() ELSE reviewed_at END,
          review_note = COALESCE($14, review_note), updated_by = COALESCE($13, updated_by),
          version = version + 1, updated_at = now()
        WHERE tenant_id = $1 AND id = $2 AND version = $3`,
      [v.tenantId, v.id, v.version, v.status, v.providerRef ?? null, v.accountStatus ?? null, v.nameMatch ?? null, v.nameMatchScore ?? null,
       v.nameRule ?? null, v.utr ?? null, v.failureReason ?? null, v.completed === true, v.reviewedBy ?? null, v.reviewNote ?? null]);
    return (r.rowCount ?? 0) === 1;
  }

  /** The account's gate columns. `penny_verified_at` is set ONLY for a passing result (0255's trigger refuses anything else). */
  async writeAccountResult(tx: TxContext, bankAccountId: string, v: { nameResult: string | null; validationId: string; verified: boolean }): Promise<void> {
    await tx.query(
      `UPDATE bank_accounts SET penny_name_result = $2, penny_validation_id = $3,
          penny_verified_at = CASE WHEN $4 THEN COALESCE(penny_verified_at, now()) ELSE NULL END, updated_at = now()
        WHERE id = $1`, [bankAccountId, v.nameResult, v.validationId, v.verified]);
  }

  /** The unauthenticated-webhook lookup (0255's definer): which tenant's check is this `fav_…`? */
  async contextForProviderRef(tx: TxContext, providerCode: string, providerRef: string): Promise<{ tenantId: string; validationId: string } | null> {
    const r = await tx.query<{ tenant_id: string; validation_id: string }>(`SELECT tenant_id, validation_id FROM bank_validation_context_for_provider_ref($1, $2)`, [providerCode, providerRef]);
    return r.rows[0] ? { tenantId: r.rows[0].tenant_id, validationId: r.rows[0].validation_id } : null;
  }

  /** Checks still `created` older than N minutes (the poll fallback), this tenant only. */
  async stuckCreated(tx: TxContext, tenantId: string, olderThanMinutes: number, limit: number): Promise<BankValidationRow[]> {
    const r = await tx.query(
      `SELECT ${COLS} FROM bank_account_validations WHERE tenant_id = $1 AND status = 'created' AND provider_ref IS NOT NULL
          AND created_at < now() - make_interval(mins => $2) ORDER BY created_at ASC LIMIT $3`, [tenantId, olderThanMinutes, limit]);
    return r.rows.map(toRow);
  }

  /** The review desk's queue: name mismatches awaiting a second person (no name in it — the reviewer reveals it on purpose). */
  async mismatches(tx: TxContext, tenantId: string, limit: number): Promise<Array<BankValidationRow & { accountLast4: string | null; holderName: string | null; kycName: string | null }>> {
    const r = await tx.query(
      `SELECT v.id, v.tenant_id, v.bank_account_id, v.user_id, v.requested_by, v.provider_code, v.provider_ref, to_char(v.budget_day, 'YYYY-MM-DD') AS budget_day,
              v.status, v.account_status, v.name_match, v.name_match_score, v.name_rule, v.utr, v.failure_reason, v.amount_paise, v.cost_paise,
              v.reviewed_by, v.reviewed_at, v.completed_at, v.created_at, v.version,
              b.account_last4, b.holder_name, u.full_name AS kyc_name
         FROM bank_account_validations v JOIN bank_accounts b ON b.id = v.bank_account_id LEFT JOIN users u ON u.id = v.user_id
        WHERE v.tenant_id = $1 AND v.status = 'name_mismatch' ORDER BY v.created_at ASC LIMIT $2`, [tenantId, limit]);
    return r.rows.map((x: any) => ({ ...toRow(x), accountLast4: x.account_last4 ?? null, holderName: x.holder_name ?? null, kycName: x.kyc_name ?? null }));
  }

  async setting(tx: TxContext, key: string): Promise<unknown> {
    const r = await tx.query<{ v: unknown }>(`SELECT kv_platform_setting($1) AS v`, [key]);
    return r.rows[0]?.v ?? null;
  }
}
