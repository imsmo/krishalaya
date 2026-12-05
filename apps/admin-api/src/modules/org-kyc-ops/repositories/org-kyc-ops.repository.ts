// apps/admin-api/src/modules/org-kyc-ops/repositories/org-kyc-ops.repository.ts · ALL SQL for the platform's organisation desk
// (PC-56 KYC-1c, D-10). kv_admin reads kyc_documents across tenants (policy kd_admin_realm) and may UPDATE only the decision columns and
// the platform_* columns (0256 column grants); it may INSERT a decision row (reveal / verify / reject, via = 'platform'). The scan's
// storage key is read inside the reveal's own transaction with the document's tenant set transaction-locally (media_assets is RLS'd to
// the current tenant) — never listed, never returned except as a 120-second signed link. Parameterised; bounded.
import { Injectable } from '@nestjs/common';
import { PoolClient } from 'pg';
import { AdminPool } from '../../../core/database/admin-pool';
import { KycStatus, RequestedAct } from '../domain/org-kyc-ops.state';

export interface OrgKycDocRow {
  id: string; tenantId: string; tenantName: string | null; subjectKind: 'user' | 'organisation'; docTypeCode: string;
  status: KycStatus; hasScan: boolean; docNoMasked: string | null; validUntil: string | null; createdAt: Date;
  reviewedAt: Date | null; reasonCode: string | null;
  requestedBy: string | null; requestedAt: Date | null; requestedAct: RequestedAct | null; requestReasonCode: string | null;
  requestNote: string | null; decidedBy: string | null;
}
const COLS = `k.id, k.tenant_id, t.display_name AS tenant_name, k.subject_kind, k.doc_type_code, k.status::text AS status,
  (k.media_id IS NOT NULL) AS has_scan, k.doc_no_masked, k.valid_until::text AS valid_until, k.created_at, k.reviewed_at, k.reason_code,
  k.platform_requested_by, k.platform_requested_at, k.platform_requested_act, k.platform_request_reason_code, k.platform_request_note,
  k.platform_decided_by`;
const toRow = (r: any): OrgKycDocRow => ({
  id: String(r.id), tenantId: String(r.tenant_id), tenantName: r.tenant_name ?? null, subjectKind: r.subject_kind, docTypeCode: r.doc_type_code,
  status: r.status, hasScan: r.has_scan === true, docNoMasked: r.doc_no_masked ?? null, validUntil: r.valid_until ?? null, createdAt: r.created_at,
  reviewedAt: r.reviewed_at ?? null, reasonCode: r.reason_code ?? null,
  requestedBy: r.platform_requested_by ?? null, requestedAt: r.platform_requested_at ?? null, requestedAct: r.platform_requested_act ?? null,
  requestReasonCode: r.platform_request_reason_code ?? null, requestNote: r.platform_request_note ?? null, decidedBy: r.platform_decided_by ?? null,
});
const FROM = `FROM kyc_documents k JOIN tenants t ON t.id = k.tenant_id`;

export interface OrgDecisionRow { act: string; fromStatus: string | null; toStatus: string; reasonCode: string | null; decidedByAdmin: string | null; via: string; decidedAt: Date }

@Injectable()
export class OrgKycOpsRepository {
  constructor(private readonly pool: AdminPool) {}

  async list(q: { status: KycStatus; tenantId?: string; awaiting?: 'request' | 'approval'; limit: number }): Promise<OrgKycDocRow[]> {
    const params: unknown[] = []; const p = (v: unknown) => { params.push(v); return `$${params.length}`; };
    const where = [`k.subject_kind = 'organisation'`, `k.deleted_at IS NULL`, `k.status = ${p(q.status)}::kyc_status`];
    if (q.tenantId) where.push(`k.tenant_id = ${p(q.tenantId)}`);
    if (q.awaiting === 'request') where.push(`k.platform_requested_by IS NULL`);
    if (q.awaiting === 'approval') where.push(`k.platform_requested_by IS NOT NULL`);
    const r = await this.pool.query(`SELECT ${COLS} ${FROM} WHERE ${where.join(' AND ')} ORDER BY k.created_at, k.id LIMIT ${p(q.limit)}`, params);
    return r.rows.map(toRow);
  }

  async get(id: string): Promise<OrgKycDocRow | null> {
    const r = await this.pool.query(`SELECT ${COLS} ${FROM} WHERE k.id = $1 AND k.deleted_at IS NULL`, [id]);
    return r.rows[0] ? toRow(r.rows[0]) : null;
  }

  async decisions(id: string): Promise<OrgDecisionRow[]> {
    const r = await this.pool.query(
      `SELECT act, from_status::text AS from_status, to_status::text AS to_status, reason_code, decided_by_admin, via, decided_at
         FROM kyc_document_decisions WHERE document_id = $1 ORDER BY decided_at, id LIMIT 200`, [id]);
    return r.rows.map((x: any) => ({ act: x.act, fromStatus: x.from_status ?? null, toStatus: x.to_status, reasonCode: x.reason_code ?? null,
      decidedByAdmin: x.decided_by_admin ?? null, via: x.via, decidedAt: x.decided_at }));
  }

  /** The organisation's verification as the go-live gate reads it (kyc_organisation_status, 0180). */
  async organisationStatus(tenantId: string): Promise<{ verified: boolean; requiredCount: number; satisfiedCount: number }> {
    const r = await this.pool.query(`SELECT verified, required_count, satisfied_count FROM kyc_organisation_status($1)`, [tenantId]);
    const x = r.rows[0] ?? {};
    return { verified: x.verified === true, requiredCount: Number(x.required_count ?? 0), satisfiedCount: Number(x.satisfied_count ?? 0) };
  }

  async getForUpdate(client: PoolClient, id: string): Promise<OrgKycDocRow | null> {
    const r = await client.query(`SELECT ${COLS} ${FROM} WHERE k.id = $1 AND k.deleted_at IS NULL FOR UPDATE OF k`, [id]);
    return r.rows[0] ? toRow(r.rows[0]) : null;
  }

  async openedBy(client: PoolClient, id: string, adminId: string): Promise<boolean> {
    const r = await client.query(
      `SELECT 1 FROM kyc_document_decisions WHERE document_id = $1 AND act = 'reveal' AND via = 'platform' AND decided_by_admin = $2 LIMIT 1`, [id, adminId]);
    return (r.rowCount ?? 0) > 0;
  }

  /** The kyc_decision_reason meta (Law 6: the grounds are data). null when the code is not an active platform ground. */
  async reasonMeta(client: PoolClient, code: string): Promise<{ acts: string[]; needsNote: boolean } | null> {
    const r = await client.query(
      `SELECT meta FROM lookup_values WHERE type_code = 'kyc_decision_reason' AND tenant_id IS NULL AND code = $1 AND is_active`, [code]);
    if (!r.rows[0]) return null;
    const m = r.rows[0].meta ?? {};
    return { acts: Array.isArray(m.acts) ? m.acts.map(String) : [], needsNote: m.needs_note === true };
  }

  /** The scan's storage key — read with the document's tenant set for THIS transaction only (media_assets is RLS'd to the tenant). */
  async scanKey(client: PoolClient, id: string, tenantId: string): Promise<string | null> {
    await client.query(`SELECT set_config('app.tenant_id', $1, true)`, [tenantId]);
    const r = await client.query(
      `SELECT m.s3_key FROM kyc_documents k JOIN media_assets m ON m.id = k.media_id
        WHERE k.id = $1 AND m.deleted_at IS NULL`, [id]);
    return r.rows[0]?.s3_key ?? null;
  }

  async insertDecision(client: PoolClient, d: {
    tenantId: string; documentId: string; act: 'reveal' | 'verify' | 'reject'; fromStatus: KycStatus; toStatus: KycStatus;
    reasonCode: string | null; note: string | null; adminId: string;
  }): Promise<void> {
    await client.query(
      `INSERT INTO kyc_document_decisions (tenant_id, document_id, act, from_status, to_status, reason_code, note, decided_by_admin, via)
       VALUES ($1, $2, $3, $4::kyc_status, $5::kyc_status, $6, $7, $8, 'platform')`,
      [d.tenantId, d.documentId, d.act, d.fromStatus, d.toStatus, d.reasonCode, d.note, d.adminId]);
  }

  async request(client: PoolClient, id: string, by: string, act: RequestedAct, reasonCode: string | null, note: string | null): Promise<void> {
    await client.query(
      `UPDATE kyc_documents SET platform_requested_by = $2, platform_requested_at = now(), platform_requested_act = $3,
              platform_request_reason_code = $4, platform_request_note = $5, updated_at = now()
        WHERE id = $1`, [id, by, act, reasonCode, note]);
  }

  async cancel(client: PoolClient, id: string): Promise<void> {
    await client.query(
      `UPDATE kyc_documents SET platform_requested_by = NULL, platform_requested_at = NULL, platform_requested_act = NULL,
              platform_request_reason_code = NULL, platform_request_note = NULL, updated_at = now()
        WHERE id = $1`, [id]);
  }

  async approve(client: PoolClient, id: string, by: string, to: 'verified' | 'rejected', reasonCode: string | null, note: string | null): Promise<void> {
    await client.query(
      `UPDATE kyc_documents SET status = $3::kyc_status, platform_decided_by = $2, reviewed_at = now(), last_decision = $4,
              reason_code = $5, reject_reason = $6, updated_at = now()
        WHERE id = $1`, [id, by, to, to === 'verified' ? 'verify' : 'reject', reasonCode, to === 'rejected' ? note : null]);
  }
}
