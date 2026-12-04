// apps/admin-api/src/modules/messaging-senders-ops/repositories/sender-ops.repository.ts · ALL SQL for the operator's view of
// `tenant_messaging_senders` (0253). kv_admin reads across tenants (policy tms_admin_realm) and may update ONLY the operator columns
// (column grants): the two people of an SMS verification and the kill-switch. Parameterised; bounded.
import { Injectable } from '@nestjs/common';
import { PoolClient } from 'pg';
import { AdminPool } from '../../../core/database/admin-pool';
import { SenderChannel, SenderStatus } from '../domain/sender-ops.state';

export interface SenderOpsRow {
  id: string; tenantId: string; channel: SenderChannel; fromDomain: string | null; fromLocalPart: string | null; smsHeader: string | null;
  displayName: string; status: SenderStatus; dkimStatus: string | null; failureReason: string | null; verifiedAt: Date | null;
  verifyRequestedBy: string | null; verifyRequestedAt: Date | null; approvedBy: string | null;
  disabledBy: string | null; disabledAt: Date | null; disabledReason: string | null; createdAt: Date; updatedAt: Date;
}
const COLS = `id, tenant_id, channel, from_domain, from_local_part, sms_header, display_name, status, dkim_status, failure_reason, verified_at,
  verify_requested_by, verify_requested_at, approved_by, disabled_by, disabled_at, disabled_reason, created_at, updated_at`;
const toRow = (r: any): SenderOpsRow => ({
  id: String(r.id), tenantId: String(r.tenant_id), channel: r.channel, fromDomain: r.from_domain ?? null, fromLocalPart: r.from_local_part ?? null,
  smsHeader: r.sms_header ?? null, displayName: String(r.display_name), status: r.status, dkimStatus: r.dkim_status ?? null,
  failureReason: r.failure_reason ?? null, verifiedAt: r.verified_at ?? null, verifyRequestedBy: r.verify_requested_by ?? null,
  verifyRequestedAt: r.verify_requested_at ?? null, approvedBy: r.approved_by ?? null, disabledBy: r.disabled_by ?? null,
  disabledAt: r.disabled_at ?? null, disabledReason: r.disabled_reason ?? null, createdAt: r.created_at, updatedAt: r.updated_at,
});

@Injectable()
export class SenderOpsRepository {
  constructor(private readonly pool: AdminPool) {}

  async list(q: { status?: SenderStatus; channel?: SenderChannel; tenantId?: string; limit: number }): Promise<SenderOpsRow[]> {
    const params: unknown[] = []; const p = (v: unknown) => { params.push(v); return `$${params.length}`; };
    const where: string[] = ['true'];
    if (q.status) where.push(`status = ${p(q.status)}`);
    if (q.channel) where.push(`channel = ${p(q.channel)}`);
    if (q.tenantId) where.push(`tenant_id = ${p(q.tenantId)}`);
    const r = await this.pool.query(`SELECT ${COLS} FROM tenant_messaging_senders WHERE ${where.join(' AND ')} ORDER BY created_at DESC, id DESC LIMIT ${p(q.limit)}`, params);
    return r.rows.map(toRow);
  }
  async getForUpdate(client: PoolClient, id: string): Promise<SenderOpsRow | null> {
    const r = await client.query(`SELECT ${COLS} FROM tenant_messaging_senders WHERE id = $1 FOR UPDATE`, [id]);
    return r.rows[0] ? toRow(r.rows[0]) : null;
  }
  async requestVerify(client: PoolClient, id: string, by: string): Promise<SenderOpsRow> {
    const r = await client.query(`UPDATE tenant_messaging_senders SET verify_requested_by = $2, verify_requested_at = now(), updated_at = now() WHERE id = $1 RETURNING ${COLS}`, [id, by]);
    return toRow(r.rows[0]);
  }
  async approve(client: PoolClient, id: string, by: string): Promise<SenderOpsRow> {
    const r = await client.query(`UPDATE tenant_messaging_senders SET status = 'verified', approved_by = $2, verified_at = now(), failure_reason = NULL, updated_at = now() WHERE id = $1 RETURNING ${COLS}`, [id, by]);
    return toRow(r.rows[0]);
  }
  async disable(client: PoolClient, id: string, by: string, reason: string): Promise<SenderOpsRow> {
    const r = await client.query(`UPDATE tenant_messaging_senders SET status = 'disabled', disabled_by = $2, disabled_at = now(), disabled_reason = $3, updated_at = now() WHERE id = $1 RETURNING ${COLS}`, [id, by, reason]);
    return toRow(r.rows[0]);
  }
}
