// modules/identity/repositories/business-kyc.repository.ts · buyer business-KYC profile (tenant-scoped ⇒ RLS).
// Stores masked GSTIN/PAN — and, PC-56 KYC-1c (D-8), the FULL checksum-valid GSTIN (a business identifier the tax invoice must
// print; CHECK ck_bkp_gstin_valid re-verifies the check digit in the database). The full value is WRITTEN here and read back only as
// a boolean (`has_full_gstin`); the one reader of the value itself is the tax invoice (payments TradeInvoiceRepository.resolveParties).
// One live profile per (tenant, user); submit is an upsert that resets the row to 'pending' for re-review.
import { Inject, Injectable } from '@nestjs/common';
import { READ_REPLICA, ReadReplicaProvider } from '../../../core/database/read-replica.provider';
import { TxContext } from '../../../core/database/unit-of-work';

export type BusinessKycStatus = 'none' | 'pending' | 'verified' | 'rejected' | 'expired';

export interface BusinessKycRow {
  id: string; tenantId: string; userId: string; businessType: string; legalName: string;
  gstinMasked: string | null; panMasked: string | null; docMediaIds: string[];
  status: BusinessKycStatus; reviewedBy: string | null; reviewedAt: Date | null; rejectReason: string | null;
  createdAt: Date; updatedAt: Date | null;
  /** Who submitted it (the upsert's first writer — always the subject today). PC-56 KYC-1a: the review's maker ≠ checker reads it. */
  createdBy: string | null;
  /** PC-56 KYC-1c: whether the full GSTIN is held (the value itself is never read back here). */
  hasFullGstin: boolean;
}

const COLS = `id, tenant_id, user_id, business_type, legal_name, gstin_masked, pan_masked, doc_media_ids,
  status, reviewed_by, reviewed_at, reject_reason, created_at, updated_at, created_by, (gstin IS NOT NULL) AS has_full_gstin`;

function toRow(r: any): BusinessKycRow {
  return {
    id: r.id, tenantId: r.tenant_id, userId: r.user_id, businessType: r.business_type, legalName: r.legal_name,
    gstinMasked: r.gstin_masked, panMasked: r.pan_masked, docMediaIds: r.doc_media_ids ?? [],
    status: r.status, reviewedBy: r.reviewed_by, reviewedAt: r.reviewed_at, rejectReason: r.reject_reason,
    createdAt: r.created_at, updatedAt: r.updated_at, createdBy: r.created_by ?? null, hasFullGstin: r.has_full_gstin === true,
  };
}

@Injectable()
export class BusinessKycRepository {
  constructor(@Inject(READ_REPLICA) private readonly replica: ReadReplicaProvider) {}

  /** Upsert the caller's profile (one per tenant+user). A re-submit overwrites the fields, clears any prior
   *  review, and resets status to 'pending'. Returns the stored row. */
  async upsert(tx: TxContext, v: {
    id: string; tenantId: string; userId: string; businessType: string; legalName: string;
    gstinMasked: string | null; panMasked: string | null; docMediaIds: string[];
    /** PC-56 KYC-1c: the full, normalised, checksum-valid GSTIN (null when none was given) */
    gstin: string | null;
  }): Promise<BusinessKycRow> {
    const r = await tx.query(
      `INSERT INTO business_kyc_profiles
         (id, tenant_id, user_id, business_type, legal_name, gstin_masked, pan_masked, doc_media_ids, status, created_by, gstin)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'pending',$3,$9)
       ON CONFLICT (tenant_id, user_id) WHERE deleted_at IS NULL
       DO UPDATE SET business_type=EXCLUDED.business_type, legal_name=EXCLUDED.legal_name,
         gstin_masked=EXCLUDED.gstin_masked, gstin=EXCLUDED.gstin, pan_masked=EXCLUDED.pan_masked, doc_media_ids=EXCLUDED.doc_media_ids,
         status='pending', reviewed_by=NULL, reviewed_at=NULL, reject_reason=NULL, updated_at=now()
       RETURNING ${COLS}`,
      [v.id, v.tenantId, v.userId, v.businessType, v.legalName, v.gstinMasked, v.panMasked, v.docMediaIds, v.gstin]);
    return toRow(r.rows[0]);
  }

  /** The caller's OWN profile (or null). Served from the replica. */
  async getForUser(tenantId: string, userId: string): Promise<BusinessKycRow | null> {
    const r = await this.replica.forTenant(tenantId).query(
      `SELECT ${COLS} FROM business_kyc_profiles WHERE tenant_id=$1 AND user_id=$2 AND deleted_at IS NULL`,
      [tenantId, userId]);
    return r.rows[0] ? toRow(r.rows[0]) : null;
  }

  /** Lock a profile for an admin review decision. */
  async getForUpdate(tx: TxContext, tenantId: string, id: string): Promise<BusinessKycRow | null> {
    const r = await tx.query(
      `SELECT ${COLS} FROM business_kyc_profiles WHERE id=$1 AND tenant_id=$2 AND deleted_at IS NULL FOR UPDATE`,
      [id, tenantId]);
    return r.rows[0] ? toRow(r.rows[0]) : null;
  }

  /** Stamp an admin review decision (verified | rejected + reason). */
  async markReviewed(tx: TxContext, tenantId: string, id: string, status: 'verified' | 'rejected', reviewerId: string, reason: string | null): Promise<void> {
    await tx.query(
      `UPDATE business_kyc_profiles SET status=$3, reviewed_by=$4, reviewed_at=now(), reject_reason=$5, updated_at=now()
       WHERE id=$1 AND tenant_id=$2 AND deleted_at IS NULL`,
      [id, tenantId, status, reviewerId, reason]);
  }
}
