// modules/communication/repositories/tenant-sender.repository.ts · PC-56 NOTIFY-1c (founder D-12) · `tenant_messaging_senders` (0253).
// Every query names the tenant explicitly AND runs under its `app.tenant_id` (RLS is the net, not the plan — Law 1). kv_app may insert and
// update only the provider's facts (column grants); the approver / disabler columns belong to the admin realm. The dispatch job reads the
// verified sender on ITS transaction (kv_relay, SELECT only).
import { Injectable } from '@nestjs/common';
import { SqlExecutor, TxContext } from '../../../core/database/unit-of-work';
import { SenderChannel, SenderStatus } from '../domain/tenant-sender.state';

export interface TenantSenderRow {
  id: string; tenantId: string; channel: SenderChannel; fromDomain: string | null; fromLocalPart: string | null; smsHeader: string | null;
  displayName: string; status: SenderStatus; providerIdentityStatus: string | null; dkimStatus: string | null; dkimTokens: string[];
  lastCheckedAt: Date | null; failureReason: string | null; verifiedAt: Date | null; createdBy: string; createdAt: Date; updatedAt: Date;
  disabledAt: Date | null; disabledReason: string | null;
}
const COLS = `id, tenant_id, channel, from_domain, from_local_part, sms_header, display_name, status, provider_identity_status, dkim_status, dkim_tokens,
  last_checked_at, failure_reason, verified_at, created_by, created_at, updated_at, disabled_at, disabled_reason`;
function toRow(r: any): TenantSenderRow {
  return {
    id: String(r.id), tenantId: String(r.tenant_id), channel: r.channel, fromDomain: r.from_domain ?? null, fromLocalPart: r.from_local_part ?? null,
    smsHeader: r.sms_header ?? null, displayName: String(r.display_name), status: r.status, providerIdentityStatus: r.provider_identity_status ?? null,
    dkimStatus: r.dkim_status ?? null, dkimTokens: Array.isArray(r.dkim_tokens) ? r.dkim_tokens.map(String) : [], lastCheckedAt: r.last_checked_at ?? null,
    failureReason: r.failure_reason ?? null, verifiedAt: r.verified_at ?? null, createdBy: String(r.created_by), createdAt: r.created_at, updatedAt: r.updated_at,
    disabledAt: r.disabled_at ?? null, disabledReason: r.disabled_reason ?? null,
  };
}

@Injectable()
export class TenantSenderRepository {
  async listForTenant(tx: TxContext, tenantId: string): Promise<TenantSenderRow[]> {
    const r = await tx.query(`SELECT ${COLS} FROM tenant_messaging_senders WHERE tenant_id = $1 ORDER BY created_at DESC LIMIT 50`, [tenantId]);
    return r.rows.map(toRow);
  }
  async getForTenant(tx: TxContext, tenantId: string, id: string, lock = false): Promise<TenantSenderRow | null> {
    const r = await tx.query(`SELECT ${COLS} FROM tenant_messaging_senders WHERE tenant_id = $1 AND id = $2${lock ? ' FOR UPDATE' : ''}`, [tenantId, id]);
    return r.rows[0] ? toRow(r.rows[0]) : null;
  }
  async liveFor(tx: TxContext, tenantId: string, channel: SenderChannel): Promise<TenantSenderRow | null> {
    const r = await tx.query(`SELECT ${COLS} FROM tenant_messaging_senders WHERE tenant_id = $1 AND channel = $2 AND status IN ('pending','verified')`, [tenantId, channel]);
    return r.rows[0] ? toRow(r.rows[0]) : null;
  }
  async insert(tx: TxContext, s: { tenantId: string; channel: SenderChannel; fromDomain: string | null; fromLocalPart: string | null; smsHeader: string | null; displayName: string; createdBy: string }): Promise<TenantSenderRow> {
    const r = await tx.query(
      `INSERT INTO tenant_messaging_senders (tenant_id, channel, from_domain, from_local_part, sms_header, display_name, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING ${COLS}`,
      [s.tenantId, s.channel, s.fromDomain, s.fromLocalPart, s.smsHeader, s.displayName, s.createdBy]);
    return toRow(r.rows[0]);
  }
  /** The provider's facts (and the status they imply — the caller has already asked the state machine). */
  async recordProviderFacts(tx: TxContext, tenantId: string, id: string, f: { status: SenderStatus; identityStatus: string | null; dkimStatus: string | null; dkimTokens: string[]; failureReason: string | null; verifiedAt: Date | null }): Promise<TenantSenderRow> {
    const r = await tx.query(
      `UPDATE tenant_messaging_senders SET status = $3, provider_identity_status = $4, dkim_status = $5, dkim_tokens = $6::jsonb, failure_reason = $7,
              verified_at = $8, last_checked_at = now(), updated_at = now()
        WHERE tenant_id = $1 AND id = $2 RETURNING ${COLS}`,
      [tenantId, id, f.status, f.identityStatus, f.dkimStatus, JSON.stringify(f.dkimTokens), f.failureReason, f.verifiedAt]);
    return toRow(r.rows[0]);
  }
  /** THE DISPATCH JOB'S READ (kv_relay, the claiming transaction): this tenant's VERIFIED sender on a channel, if any. */
  async verifiedFor(x: SqlExecutor, tenantId: string, channel: SenderChannel): Promise<TenantSenderRow | null> {
    const r = await x.query(`SELECT ${COLS} FROM tenant_messaging_senders WHERE tenant_id = $1 AND channel = $2 AND status = 'verified'`, [tenantId, channel]);
    return r.rows[0] ? toRow(r.rows[0]) : null;
  }
}
