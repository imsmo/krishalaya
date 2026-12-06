// modules/payments/repositories/settlement-line.repository.ts
// Per-order settlement breakdown (seller-tagged) — the source the statement generator aggregates.
// Written at settlement (in the relay/settlement tx); idempotent per order. tenant_id in EVERY
// query (Law 1); RLS is the net. bigint minor units only.
import { Injectable } from '@nestjs/common';
import { TxContext } from '../../../core/database/unit-of-work';

export interface SettlementLineInput {
  tenantId: string; sellerUserId: string; orderId: string;
  grossMinor: bigint; commissionMinor: bigint; gstMinor: bigint; tdsMinor: bigint; netMinor: bigint;
  tenantCommissionMinor?: bigint; platformFeesMinor?: bigint;   // breakdown for precise dispute-refund reversal
  /** PC-56 TENANT-SW-a (F-10): commission the BUYER paid (charged_to=buyer) and its GST — never in commission_minor / gst_minor. */
  buyerCommissionMinor?: bigint; buyerCommissionGstMinor?: bigint;
}
export interface SellerPeriodAggregate { grossMinor: bigint; commissionMinor: bigint; taxMinor: bigint; netMinor: bigint; lineCount: number; }

/** PC-56 FOLLOW-14 F13-1 · how a `[from, to)` pair is read.
 *  `ist_day` — `from` / `to` are CALENDAR DAYS (YYYY-MM-DD) counted in India: each edge is `($n::date::timestamp AT TIME ZONE
 *    'Asia/Kolkata')`, midnight IST, whatever the session TimeZone is. The nightly clock and the settlement cycles read this way.
 *  `instant` — `$n::timestamptz`, unchanged: the on-demand POST /settlement-statements/generate keeps its reading (a live surface;
 *    FOLLOW-14 changes nothing a user sees), so a bare date there is still midnight in the session's TimeZone. */
export type SettlementWindowBasis = 'ist_day' | 'instant';
const IST_DAY = /^\d{4}-\d{2}-\d{2}$/;
/** An `ist_day` window must be two calendar days — an instant would be silently truncated by `::date`. */
export function assertIstDays(from: string, to: string): void {
  if (!IST_DAY.test(from) || !IST_DAY.test(to)) throw new Error(`an ist_day settlement window takes YYYY-MM-DD days, got [${from}, ${to})`);
}

@Injectable()
export class SettlementLineRepository {
  /** Idempotent insert (one line per order) within the caller's tx. */
  async insert(tx: TxContext, l: SettlementLineInput): Promise<void> {
    await tx.query(
      `INSERT INTO settlement_lines (tenant_id, seller_user_id, order_id, gross_minor, commission_minor, gst_minor, tds_minor, net_minor, tenant_commission_minor, platform_fees_minor,
                                     buyer_commission_minor, buyer_commission_gst_minor)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) ON CONFLICT (tenant_id, order_id) DO NOTHING`,
      [l.tenantId, l.sellerUserId, l.orderId, l.grossMinor.toString(), l.commissionMinor.toString(), l.gstMinor.toString(), l.tdsMinor.toString(), l.netMinor.toString(),
       (l.tenantCommissionMinor ?? 0n).toString(), (l.platformFeesMinor ?? 0n).toString(), (l.buyerCommissionMinor ?? 0n).toString(), (l.buyerCommissionGstMinor ?? 0n).toString()]);
  }

  /** The settlement line for an order (or null) — the source for a precise dispute-refund reversal. */
  async findByOrder(tx: TxContext, tenantId: string, orderId: string): Promise<{ sellerUserId: string; grossMinor: bigint; commissionMinor: bigint; gstMinor: bigint; tdsMinor: bigint; netMinor: bigint; tenantCommissionMinor: bigint; platformFeesMinor: bigint; buyerCommissionMinor: bigint; buyerCommissionGstMinor: bigint; statementId: string | null } | null> {
    const r = await tx.query(
      `SELECT seller_user_id, gross_minor, commission_minor, gst_minor, tds_minor, net_minor, tenant_commission_minor, platform_fees_minor,
              buyer_commission_minor, buyer_commission_gst_minor, statement_id
         FROM settlement_lines WHERE tenant_id=$1 AND order_id=$2`, [tenantId, orderId]);
    const x = r.rows[0];
    if (!x) return null;
    return { sellerUserId: x.seller_user_id, grossMinor: BigInt(x.gross_minor), commissionMinor: BigInt(x.commission_minor),
      gstMinor: BigInt(x.gst_minor), tdsMinor: BigInt(x.tds_minor), netMinor: BigInt(x.net_minor),
      tenantCommissionMinor: BigInt(x.tenant_commission_minor), platformFeesMinor: BigInt(x.platform_fees_minor),
      buyerCommissionMinor: BigInt(x.buyer_commission_minor ?? 0), buyerCommissionGstMinor: BigInt(x.buyer_commission_gst_minor ?? 0), statementId: x.statement_id ?? null };
  }
  /** Remove an order's settlement line when reversing it (only while NOT yet rolled into a statement). */
  async deleteByOrder(tx: TxContext, tenantId: string, orderId: string): Promise<number> {
    const r = await tx.query(`DELETE FROM settlement_lines WHERE tenant_id=$1 AND order_id=$2 AND statement_id IS NULL`, [tenantId, orderId]);
    return r.rowCount ?? 0;
  }

  /** Aggregate the seller's UN-statemented lines in [from, to) — the lines are locked FOR UPDATE so generation is atomic.
   *  PC-56 TEST-1 FIX: this used to put `FOR UPDATE` on the aggregate query itself, which Postgres refuses outright
   *  ("FOR UPDATE is not allowed with aggregate functions", 0A000) — so EVERY settlement statement generation (the cadence
   *  job and the on-demand endpoint) failed before it allocated a number. The rows are now locked in a sub-select and
   *  summed outside it: same rows, same lock, same totals. Found by billing-documents.integration.spec.ts. */
  async aggregateOpenForUpdate(tx: TxContext, tenantId: string, sellerUserId: string, from: string, to: string, basis: SettlementWindowBasis = 'instant'): Promise<SellerPeriodAggregate> {
    if (basis === 'ist_day') assertIstDays(from, to);
    const r = basis === 'ist_day'
      ? await tx.query<any>(
        `SELECT COALESCE(SUM(gross_minor),0)::text gross, COALESCE(SUM(commission_minor),0)::text commission,
                COALESCE(SUM(gst_minor + tds_minor),0)::text tax, COALESCE(SUM(net_minor),0)::text net, count(*)::int n
           FROM (SELECT gross_minor, commission_minor, gst_minor, tds_minor, net_minor
                   FROM settlement_lines
                  WHERE tenant_id=$1 AND seller_user_id=$2 AND statement_id IS NULL
                    AND created_at >= ($3::date::timestamp AT TIME ZONE 'Asia/Kolkata') AND created_at < ($4::date::timestamp AT TIME ZONE 'Asia/Kolkata')
                  FOR UPDATE) locked`,
        [tenantId, sellerUserId, from, to])
      : await tx.query<any>(
        `SELECT COALESCE(SUM(gross_minor),0)::text gross, COALESCE(SUM(commission_minor),0)::text commission,
                COALESCE(SUM(gst_minor + tds_minor),0)::text tax, COALESCE(SUM(net_minor),0)::text net, count(*)::int n
           FROM (SELECT gross_minor, commission_minor, gst_minor, tds_minor, net_minor
                   FROM settlement_lines
                  WHERE tenant_id=$1 AND seller_user_id=$2 AND statement_id IS NULL
                    AND created_at >= $3::timestamptz AND created_at < $4::timestamptz
                  FOR UPDATE) locked`,
        [tenantId, sellerUserId, from, to]);
    const row = r.rows[0];
    return { grossMinor: BigInt(row.gross), commissionMinor: BigInt(row.commission), taxMinor: BigInt(row.tax), netMinor: BigInt(row.net), lineCount: row.n };
  }

  /** Worker finder (cross-tenant; kv_relay): distinct (tenant, seller) with UN-statemented lines in the IST days [from, to).
   *  PC-56 FOLLOW-14 F13-1: the edges are midnight IST, stated in SQL — never the session TimeZone. Its only caller is the nightly clock,
   *  which then generates with basis `ist_day`, so the claim and the statement read the same lines. The dry run
   *  (db/scripts/report-settlement-statements-nightly.js NIGHT_SQL) uses this exact predicate; follow14-dark-jobs-speak.spec.ts pins it. */
  async findSellersWithOpenLines(tx: TxContext, from: string, to: string, limit: number): Promise<Array<{ tenantId: string; sellerUserId: string }>> {
    assertIstDays(from, to);
    const r = await tx.query<any>(
      `SELECT DISTINCT tenant_id, seller_user_id FROM settlement_lines
        WHERE statement_id IS NULL AND created_at >= ($1::date::timestamp AT TIME ZONE 'Asia/Kolkata') AND created_at < ($2::date::timestamp AT TIME ZONE 'Asia/Kolkata')
        ORDER BY tenant_id, seller_user_id LIMIT $3`, [from, to, limit]);
    return r.rows.map((x: any) => ({ tenantId: x.tenant_id, sellerUserId: x.seller_user_id }));
  }

  /** Attach the generated statement to its lines (so they aren't double-counted next cycle). */
  async linkToStatement(tx: TxContext, tenantId: string, sellerUserId: string, from: string, to: string, statementId: string, basis: SettlementWindowBasis = 'instant'): Promise<number> {
    if (basis === 'ist_day') assertIstDays(from, to);
    const r = basis === 'ist_day'
      ? await tx.query(
        `UPDATE settlement_lines SET statement_id=$5
          WHERE tenant_id=$1 AND seller_user_id=$2 AND statement_id IS NULL
            AND created_at >= ($3::date::timestamp AT TIME ZONE 'Asia/Kolkata') AND created_at < ($4::date::timestamp AT TIME ZONE 'Asia/Kolkata')`,
        [tenantId, sellerUserId, from, to, statementId])
      : await tx.query(
        `UPDATE settlement_lines SET statement_id=$5
          WHERE tenant_id=$1 AND seller_user_id=$2 AND statement_id IS NULL AND created_at >= $3::timestamptz AND created_at < $4::timestamptz`,
        [tenantId, sellerUserId, from, to, statementId]);
    return r.rowCount ?? 0;
  }
}
