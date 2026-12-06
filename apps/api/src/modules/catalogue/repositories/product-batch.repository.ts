// modules/catalogue/repositories/product-batch.repository.ts · tenant store inventory (RLS).
import { Inject, Injectable } from '@nestjs/common';
import { READ_REPLICA, ReadReplicaProvider } from '../../../core/database/read-replica.provider';
import { TxContext } from '../../../core/database/unit-of-work';
import { ProductBatch } from '../domain/product-batch.entity';
import { pgDate } from '../../../core/database/pg-date';
// [PC-56 TENANT-6b-1] `date` columns are read through core/database/pg-date. The shape this file used —
// `String(row.some_date).slice(0, 10)` — yields "Mon Jul 13" for the JS Date node-pg hands back for a `date`
// (oid 1082), in EVERY timezone. Verified against the live schema: every column it was applied to here is a
// `date`. `pgDate` returns the calendar day PostgreSQL holds and passes an already-formatted string through.

const COLS = `id, tenant_id, product_id, seller_user_id, batch_no, mfg_date, expiry_date, mrp_minor, currency_code, qty_received, qty_remaining, unit_code, is_recalled, recall_reason`;
const toDomain = (r: any): ProductBatch => ProductBatch.rehydrate({ id: r.id, tenantId: r.tenant_id, productId: r.product_id, sellerUserId: r.seller_user_id, batchNo: r.batch_no, mfgDate: r.mfg_date, expiryDate: r.expiry_date, mrpMinor: r.mrp_minor != null ? BigInt(r.mrp_minor) : null, currencyCode: r.currency_code, qtyReceived: Number(r.qty_received), qtyRemaining: Number(r.qty_remaining), unitCode: r.unit_code, isRecalled: r.is_recalled, recallReason: r.recall_reason });

@Injectable()
export class ProductBatchRepository {
  constructor(@Inject(READ_REPLICA) private readonly replica: ReadReplicaProvider) {}
  async insert(tx: TxContext, b: ProductBatch): Promise<void> {
    const v = b.toProps();
    await tx.query(
      `INSERT INTO product_batches (id, tenant_id, product_id, seller_user_id, batch_no, mfg_date, expiry_date, mrp_minor, currency_code, qty_received, qty_remaining, unit_code, is_recalled)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
      [v.id, v.tenantId, v.productId, v.sellerUserId, v.batchNo, v.mfgDate, v.expiryDate, v.mrpMinor?.toString() ?? null, v.currencyCode, v.qtyReceived, v.qtyRemaining, v.unitCode, v.isRecalled]);
  }
  async update(tx: TxContext, b: ProductBatch): Promise<void> {
    const v = b.toProps();
    await tx.query(
      `UPDATE product_batches SET qty_remaining=$3, is_recalled=$4, recall_reason=$5, updated_at=now()
       WHERE id=$1 AND tenant_id=$2 AND deleted_at IS NULL`,
      [v.id, v.tenantId, v.qtyRemaining, v.isRecalled, v.recallReason]);
  }
  async getForUpdate(tx: TxContext, tenantId: string, id: string): Promise<ProductBatch | null> {
    const r = await tx.query(`SELECT ${COLS} FROM product_batches WHERE id=$1 AND tenant_id=$2 AND deleted_at IS NULL FOR UPDATE`, [id, tenantId]);
    return r.rows[0] ? toDomain(r.rows[0]) : null;
  }
  /** PC-56 FOLLOW-13 T-3: the batch as its reminder names it — read as kv_app inside the organisation's own transaction (RLS), no lock.
   *  The kv_relay claim stays on its seven granted columns (0267); the store owner and batch number are read here instead. */
  async getInTx(tx: TxContext, tenantId: string, id: string): Promise<ProductBatch | null> {
    const r = await tx.query(`SELECT ${COLS} FROM product_batches WHERE id=$1 AND tenant_id=$2 AND deleted_at IS NULL`, [id, tenantId]);
    return r.rows[0] ? toDomain(r.rows[0]) : null;
  }
  /** Worker job: in-stock batches due a reminder, read across tenants on the kv_relay executor.
   *  PC-56 FOLLOW-10b P-2: no `FOR UPDATE SKIP LOCKED` — the job's claim transaction committed before any alert was written, so the
   *  lock guarded nothing; 0267 grants kv_relay SELECT on exactly these seven columns and no UPDATE.
   *  PC-56 FOLLOW-14 F13-5: MILESTONES, NOT A DRIP — only batches whose expiry date is exactly one of `expiryDates` (today + 7, + 1,
   *  + 0 in India: domain/batch-expiry-milestones.ts), never "everything within 30 days, every day". Same seven granted columns. */
  async findExpiringSoon(tx: TxContext, expiryDates: readonly string[], limit: number): Promise<Array<{ id: string; tenantId: string; productId: string; expiryDate: string }>> {
    const r = await tx.query(
      `SELECT id, tenant_id, product_id, expiry_date FROM product_batches
        WHERE deleted_at IS NULL AND is_recalled = false AND qty_remaining > 0
          AND expiry_date = ANY($1::date[])
        ORDER BY expiry_date ASC, id ASC LIMIT $2`,
      [expiryDates, limit]);
    return r.rows.map((x: any) => ({ id: x.id, tenantId: x.tenant_id, productId: x.product_id, expiryDate: pgDate(x.expiry_date) }));
  }

  /** PC-56 FOLLOW-14 F13-5: record that `batchId` has had its `daysBefore` reminder — kv_app, inside the organisation's own transaction
   *  (RLS; 0271 grants kv_app SELECT + INSERT only). true = this call recorded it (send the reminder); false = it was already sent
   *  (on any earlier day or tick), so the caller writes nothing. The row and the outbox event commit together or not at all. */
  async recordReminder(tx: TxContext, tenantId: string, batchId: string, daysBefore: number, expiryDate: string): Promise<boolean> {
    const r = await tx.query(
      `INSERT INTO batch_expiry_reminders (tenant_id, batch_id, days_before, expiry_date) VALUES ($1, $2, $3, $4::date)
       ON CONFLICT (tenant_id, batch_id, days_before) DO NOTHING RETURNING batch_id`,
      [tenantId, batchId, daysBefore, expiryDate]);
    return (r.rowCount ?? r.rows.length) > 0;
  }

  async list(tenantId: string, opts: { productId?: string; includeExpired: boolean; limit: number }): Promise<ProductBatch[]> {
    const r = await this.replica.forTenant(tenantId).query(
      `SELECT ${COLS} FROM product_batches
        WHERE tenant_id=$1 AND deleted_at IS NULL
          AND ($2::uuid IS NULL OR product_id=$2)
          AND ($3 = true OR expiry_date IS NULL OR expiry_date >= CURRENT_DATE)
        ORDER BY expiry_date NULLS LAST, created_at DESC LIMIT $4`,
      [tenantId, opts.productId ?? null, opts.includeExpired, opts.limit]);
    return r.rows.map(toDomain);
  }
}
