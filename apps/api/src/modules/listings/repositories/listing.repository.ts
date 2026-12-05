// modules/listings/repositories/listing.repository.ts
// ALL SQL for the listings aggregate. Production rules enforced here:
//  • tenant_id in EVERY query (Law 1; RLS is the safety net, not the plan)
//  • writes on the tenant's shard inside the caller's tx; reads on a replica (CQRS, Law 12)
//  • optimistic concurrency via version (lost-update protection at billions of writes)
//  • parameterised queries only (no string concatenation -> no SQL injection)
import { Inject, Injectable } from '@nestjs/common';
import { ReadReplicaProvider, READ_REPLICA } from '../../../core/database/read-replica.provider';
import { TxContext } from '../../../core/database/unit-of-work';
import { Listing } from '../domain/listing.entity';
import { ListingConcurrencyError, ListingNotFoundError } from '../domain/listing.errors';
import { ListingMapper, ListingRow } from './listing.mapper';

const COLS = `id, tenant_id, seller_user_id, product_id, category_id, title, description,
  quantity_total, quantity_available, min_order_qty, unit_code, price_minor, currency_code,
  organic_claim, status, sale_type, pincode, region_id, lat, lng, visibility, ai_extracted,
  publish_at, published_at, expires_at, version`;
// PC-56 TENANT-2a: reads also carry the QC clock (0138), the rejection reason (0005's column, finally written)
// and the read-only staff creator. INSERT deliberately does NOT — a new listing has no QC history to write.
const READ_COLS = `${COLS}, qc_submitted_at, qc_reviewed_by, qc_reviewed_at, reject_reason, created_by, harvest_date::text AS harvest_date`;
// TENANT-2b: INSERT also writes the two create-time facts the entity now carries.
const INSERT_COLS = `${COLS}, created_by, harvest_date`;

@Injectable()
export class ListingRepository {
  constructor(@Inject(READ_REPLICA) private readonly replica: ReadReplicaProvider) {}

  /** WRITE — insert within the caller's transaction (shard already bound). */
  async insert(tx: TxContext, l: Listing): Promise<void> {
    const p = l.toProps();
    await tx.query(
      `INSERT INTO listings
        (${INSERT_COLS})
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28)`,
      [p.id, p.tenantId, p.sellerUserId, p.productId, p.categoryId, p.title, p.description ?? null,
       p.quantityTotal, p.quantityAvailable, p.minOrderQty, p.unitCode, p.priceMinor.toString(),
       p.currencyCode, p.organicClaim, p.status, p.saleType, p.pincode ?? null, p.regionId ?? null,
       p.lat ?? null, p.lng ?? null, p.visibility, p.aiExtracted, p.publishAt ?? null,
       p.publishedAt ?? null, p.expiresAt ?? null, p.version, p.createdBy ?? null, p.harvestDate ?? null],
    );
  }

  /** PC-56 TENANT-11c — the only writer of `listings.group_lot_id` (0005): the group lot this listing sells. Set once, at create. */
  async setGroupLot(tx: TxContext, tenantId: string, id: string, groupLotId: string): Promise<void> {
    const r = await tx.query(`UPDATE listings SET group_lot_id=$3 WHERE id=$1 AND tenant_id=$2 AND group_lot_id IS NULL AND deleted_at IS NULL`, [id, tenantId, groupLotId]);
    if (r.rowCount !== 1) throw new Error(`listings.group_lot_id write touched ${r.rowCount} rows for ${id}`);
  }

  /** WRITE — optimistic-locked update. Throws on concurrent modification.
   *  PC-56 FOLLOW-1b (0258): `release` names the PLATFORM path doing this write. 0258's trigger refuses `held → published` and
   *  `reserved_auction → published` unless the transaction has set `krishalaya.listing_release` to 'moderation' / 'auction'
   *  respectively. Only the auction's in-transaction paths (ListingService.releaseFromAuctionInTx / consumeForAuctionInTx) pass
   *  'auction'; nothing in apps/api passes 'moderation' (the desk lives in admin-api — Law 11). The setting is transaction-local
   *  and is CLEARED again right after this one statement (on success), so a later write in the same transaction never inherits it. */
  async update(tx: TxContext, l: Listing, release?: 'auction' | 'moderation'): Promise<void> {
    // No try/finally: a failed write aborts the transaction (and with it the transaction-local setting); a reset issued into an
    // aborted transaction would only replace the real error with "current transaction is aborted".
    if (release) await tx.query(`SELECT set_config('krishalaya.listing_release', $1, true)`, [release]);
    await this.updateRow(tx, l);
    if (release) await tx.query(`SELECT set_config('krishalaya.listing_release', '', true)`);
  }

  private async updateRow(tx: TxContext, l: Listing): Promise<void> {
    const p = l.toProps();
    const r = await tx.query(
      `UPDATE listings SET
         title=$3, description=$4, quantity_total=$5, quantity_available=$6, min_order_qty=$7,
         price_minor=$8, status=$9, published_at=$10, expires_at=$11,
         qc_submitted_at=$13, qc_reviewed_by=$14, qc_reviewed_at=$15, reject_reason=$16,
         version = version + 1, updated_at = now()
       WHERE id=$1 AND tenant_id=$2 AND version=$12 AND deleted_at IS NULL`,
      [p.id, p.tenantId, p.title, p.description ?? null, p.quantityTotal, p.quantityAvailable,
       p.minOrderQty, p.priceMinor.toString(), p.status, p.publishedAt ?? null, p.expiresAt ?? null, p.version,
       p.qcSubmittedAt ?? null, p.qcReviewedBy ?? null, p.qcReviewedAt ?? null, p.rejectReason ?? null],
    );
    if (r.rowCount === 0) throw new ListingConcurrencyError(p.id);
  }

  /** WRITE — soft delete (DPDP-friendly; never hard-delete history). */
  async softDelete(tx: TxContext, tenantId: string, id: string): Promise<void> {
    await tx.query(`UPDATE listings SET deleted_at = now() WHERE id=$1 AND tenant_id=$2`, [id, tenantId]);
  }

  /** READ for mutation — fetch on the WRITE connection inside a tx (consistent read). */
  async getForUpdate(tx: TxContext, tenantId: string, id: string): Promise<Listing> {
    const r = await tx.query<ListingRow>(
      `SELECT ${READ_COLS} FROM listings WHERE id=$1 AND tenant_id=$2 AND deleted_at IS NULL FOR UPDATE`,
      [id, tenantId],
    );
    if (!r.rows[0]) throw new ListingNotFoundError(id);
    return ListingMapper.toDomain(r.rows[0]);
  }

  /** READ — single listing off a replica (no lock; tolerant of small lag). */
  async findById(tenantId: string, id: string): Promise<Listing | null> {
    const r = await this.replica.forTenant(tenantId).query<ListingRow>(
      `SELECT ${READ_COLS} FROM listings WHERE id=$1 AND tenant_id=$2 AND deleted_at IS NULL`,
      [id, tenantId],
    );
    return r.rows[0] ? ListingMapper.toDomain(r.rows[0]) : null;
  }

  /** PC-56 TENANT-11d — the listing as it stands NOW, on the caller's transaction (a requirement line's stock check must not read a
   *  cached or lagging copy: "available ≥ quantity" is decided on the write connection). No lock: the listing stays the seller's. */
  async findInTx(tx: TxContext, tenantId: string, id: string): Promise<Listing | null> {
    const r = await tx.query<ListingRow>(`SELECT ${READ_COLS} FROM listings WHERE id=$1 AND tenant_id=$2 AND deleted_at IS NULL`, [id, tenantId]);
    return r.rows[0] ? ListingMapper.toDomain(r.rows[0]) : null;
  }

  /** PC-56 TENANT-11d (A6) — MEMBER STOCK for a requirement, by RULE: this tenant's PUBLISHED listings of the same product (or,
   *  when the requirement names only a category, the same category), in the requirement's unit, available ≥ 1, whose seller is
   *  an active member of the tenant and is not the buyer. Ordered by price ascending, then distance (km, haversine) when the
   *  requirement's delivery pincode AND the listing's pincode (or the listing's own lat/lng) carry coordinates — otherwise by
   *  price alone (distance NULL, said so on screen). Bounded. No score is computed: none exists. */
  async memberStock(tenantId: string, m: { productId: string | null; categoryId: string | null; unitCode: string; excludeSellerId: string; deliveryPincode: string | null; limit: number }): Promise<Array<{
    id: string; sellerUserId: string; title: string; quantityAvailable: string; unitCode: string; priceMinor: string; pincode: string | null; distanceKm: number | null;
    sellerName: string | null; sellerPhone: string | null; matchedOn: 'product' | 'category';
  }>> {
    if (!m.productId && !m.categoryId) return [];
    const params: unknown[] = [tenantId, m.unitCode, m.excludeSellerId, m.deliveryPincode, m.limit];
    const on = m.productId ? (params.push(m.productId), `l.product_id = $${params.length}`) : (params.push(m.categoryId), `l.category_id = $${params.length}`);
    const r = await this.replica.forTenant(tenantId).query(
      `WITH dest AS (SELECT lat, lng FROM pincodes WHERE pincode = $4 AND lat IS NOT NULL AND lng IS NOT NULL LIMIT 1)
       SELECT l.id, l.seller_user_id, l.title, l.quantity_available::text AS qa, l.unit_code, l.price_minor::text AS price, l.pincode,
              u.full_name AS seller_name, u.phone AS seller_phone,
              CASE WHEN d.lat IS NULL OR COALESCE(l.lat, pc.lat) IS NULL THEN NULL ELSE
                round((6371 * 2 * asin(sqrt(power(sin(radians((COALESCE(l.lat, pc.lat) - d.lat) / 2)), 2)
                  + cos(radians(d.lat)) * cos(radians(COALESCE(l.lat, pc.lat))) * power(sin(radians((COALESCE(l.lng, pc.lng) - d.lng) / 2)), 2))))::numeric, 1) END AS km
         FROM listings l
         JOIN users u ON u.id = l.seller_user_id
         LEFT JOIN pincodes pc ON pc.pincode = l.pincode
         LEFT JOIN dest d ON true
        WHERE l.tenant_id = $1 AND l.status = 'published' AND l.deleted_at IS NULL AND ${on}
          AND l.unit_code = $2 AND l.quantity_available >= 1 AND l.seller_user_id <> $3
          AND EXISTS (SELECT 1 FROM user_tenant_roles utr WHERE utr.tenant_id = l.tenant_id AND utr.user_id = l.seller_user_id AND utr.is_active = true)
        ORDER BY l.price_minor ASC, km ASC NULLS LAST, l.id ASC
        LIMIT $5`, params);
    return r.rows.map((x: any) => ({ id: x.id, sellerUserId: x.seller_user_id, title: x.title, quantityAvailable: x.qa, unitCode: x.unit_code, priceMinor: x.price,
      pincode: x.pincode ?? null, distanceKm: x.km == null ? null : Number(x.km), sellerName: x.seller_name, sellerPhone: x.seller_phone, matchedOn: m.productId ? 'product' as const : 'category' as const }));
  }

  /** READ — seller's listings, cursor-paginated off a replica. */
  async listBySeller(tenantId: string, sellerUserId: string, afterId: string | null, limit: number): Promise<Listing[]> {
    const r = await this.replica.forTenant(tenantId).query<ListingRow>(
      `SELECT ${READ_COLS} FROM listings
       WHERE tenant_id=$1 AND seller_user_id=$2 AND deleted_at IS NULL
         AND ($3::uuid IS NULL OR id < $3)
       ORDER BY id DESC LIMIT $4`,
      [tenantId, sellerUserId, afterId, limit],
    );
    return r.rows.map(ListingMapper.toDomain);
  }

  /** JOB READ — active listings past expiry, locked for this worker (per-tenant shard). */
  async findDueForExpiry(tx: TxContext, tenantId: string, now: Date, limit: number): Promise<Listing[]> {
    const r = await tx.query<ListingRow>(
      `SELECT ${READ_COLS} FROM listings
       WHERE tenant_id=$1 AND status='published' AND expires_at IS NOT NULL AND expires_at < $2 AND deleted_at IS NULL
       ORDER BY expires_at ASC LIMIT $3 FOR UPDATE SKIP LOCKED`,
      [tenantId, now, limit],
    );
    return r.rows.map(ListingMapper.toDomain);
  }

  /** JOB READ — listings whose scheduled publish_at has arrived (per-tenant shard). */
  async findDueForPublish(tx: TxContext, tenantId: string, now: Date, limit: number): Promise<Listing[]> {
    const r = await tx.query<ListingRow>(
      `SELECT ${READ_COLS} FROM listings
       WHERE tenant_id=$1 AND status='draft' AND publish_at IS NOT NULL AND publish_at <= $2 AND deleted_at IS NULL
       ORDER BY publish_at ASC LIMIT $3 FOR UPDATE SKIP LOCKED`,
      [tenantId, now, limit],
    );
    return r.rows.map(ListingMapper.toDomain);
  }
}
