// modules/payments/repositories/payout-batch.repository.ts
// SQL for the payout BATCH bookkeeping table + the cross-tenant claim of queued payouts into a batch.
// PC-56 TENANT-4b CORRECTION. The header used to say payout_batches is "outside tenant RLS ... a run can
// span tenants", and the two read methods were written to match: `list` built `WHERE 1=1` and `getById`
// was `WHERE id=$1`, neither taking a tenant id, while the controller exposed both to any holder of
// `payout.approve`. One FPO could list another's payout runs with totals and counts. Two things changed:
// 0143 put RLS on the table (the worker roles hold BYPASSRLS, so the sweep is untouched), and EVERY read
// here now takes `tenantId` and filters on it. Two independent gates, because a policy alone would have
// been invisible in this file and a predicate alone was what we had.
// The batch CLOSE runs on the PRIVILEGED worker connection (PC-56 FOLLOW-1a; the sweep that used to write here —
// runBatch — is deleted); the approval-plane writes run as the app role inside a tenant-scoped UnitOfWork. Reads go to the replica (CQRS). Amounts are bigint
// minor units. Claiming uses FOR UPDATE SKIP LOCKED so concurrent workers never grab the same payout.
import { Injectable } from '@nestjs/common';
import { PgPoolProvider } from '../../../core/database/pg-pool.provider';
import { TxContext } from '../../../core/database/unit-of-work';
import { PayoutBatch } from '../domain/payout-batch.entity';
import { PayoutBatchStatus } from '../domain/payout-batch.state';
import { memberSuspendedSql } from '../../../shared/sql/member-suspension.sql';

const COLS = `id, tenant_id, batch_type, total_minor, count, status, executed_at, created_at,
  prepared_by, prepared_at, decided_by, decided_at, decision_note, cut_off_at, execute_at,
  checker_threshold_minor, preflight, items_total_minor`;

function toDomain(r: any): PayoutBatch {
  return PayoutBatch.rehydrate({
    id: r.id, tenantId: r.tenant_id, batchType: r.batch_type, totalMinor: BigInt(r.total_minor),
    count: r.count, status: r.status as PayoutBatchStatus, executedAt: r.executed_at, createdAt: r.created_at,
  });
}

/** The approval plane's own view of a batch (0143's columns). Kept as a row shape rather than folded into
 *  the PayoutBatch aggregate: the aggregate's job is the running total during a disbursement, and the
 *  approval is a different lifecycle over the same row. */
export interface PayoutBatchApprovalRow {
  id: string; tenantId: string | null; batchType: string; status: PayoutBatchStatus;
  itemsTotalMinor: bigint; totalMinor: bigint; count: number;
  preparedBy: string | null; preparedAt: Date | null;
  decidedBy: string | null; decidedAt: Date | null; decisionNote: string | null;
  cutOffAt: Date | null; executeAt: Date | null;
  checkerThresholdMinor: bigint | null;
  preflight: unknown;
  createdAt: Date;
}

function toApprovalRow(r: any): PayoutBatchApprovalRow {
  return {
    id: r.id, tenantId: r.tenant_id, batchType: r.batch_type, status: r.status as PayoutBatchStatus,
    itemsTotalMinor: BigInt(r.items_total_minor ?? 0), totalMinor: BigInt(r.total_minor), count: r.count,
    preparedBy: r.prepared_by ?? null, preparedAt: r.prepared_at ?? null,
    decidedBy: r.decided_by ?? null, decidedAt: r.decided_at ?? null, decisionNote: r.decision_note ?? null,
    cutOffAt: r.cut_off_at ?? null, executeAt: r.execute_at ?? null,
    checkerThresholdMinor: r.checker_threshold_minor === null || r.checker_threshold_minor === undefined ? null : BigInt(r.checker_threshold_minor),
    preflight: r.preflight ?? null, createdAt: r.created_at,
  };
}

@Injectable()
export class PayoutBatchRepository {
  constructor(private readonly pools: PgPoolProvider) {}

  /** Persist the running total + status after a transition (privileged worker tx). */
  async update(tx: TxContext, b: PayoutBatch): Promise<void> {
    const v = b.toProps();
    await tx.query(
      `UPDATE payout_batches SET total_minor=$2, count=$3, status=$4, executed_at=$5, updated_at=now() WHERE id=$1`,
      [v.id, v.totalMinor.toString(), v.count, v.status, v.executedAt]);
  }

  /* PC-56 FOLLOW-1a (founder D-3): `claimQueuedIntoBatch` — the sweep's cross-tenant claim of EVERY tenant's queued payouts
   * into one `open` batch, for `PayoutBatchService.runBatch` — is deleted with runBatch. It had no other caller. */

  /* ---------------- the batch close (PC-56 FOLLOW-1a, founder D-4) ---------------- */

  /** Batches that MAY be finished: approved-and-due (the DB clock, NULL = as soon as approved) or already executing. A
   *  candidate list only — each is re-read under its own lock and decided by `batchCloseVerdict`. Privileged worker tx. */
  async closeCandidates(tx: TxContext, limit: number): Promise<string[]> {
    const r = await tx.query<{ id: string }>(
      `SELECT id::text AS id FROM payout_batches
        WHERE status IN ('approved','executing') AND (execute_at IS NULL OR execute_at <= now())
        ORDER BY created_at ASC LIMIT $1`, [limit]);
    return r.rows.map((x) => x.id);
  }

  /** Lock ONE batch for the close and read what the verdict needs, with the DATABASE's clock (`now()`), never the
   *  process's: the claim and 0257's trigger measure `execute_at` against the same clock. SKIP LOCKED: a batch another
   *  worker is closing is simply not this tick's. */
  async lockForClose(tx: TxContext, id: string): Promise<{ batch: PayoutBatch; batchType: string; executeAt: Date | null; dbNow: Date } | null> {
    const r = await tx.query(`SELECT ${COLS}, now() AS db_now FROM payout_batches WHERE id=$1 FOR UPDATE SKIP LOCKED`, [id]);
    const x = r.rows[0];
    return x ? { batch: toDomain(x), batchType: x.batch_type, executeAt: x.execute_at ?? null, dbNow: x.db_now } : null;
  }

  /** Every payout's status in the batch, and the Σ of the ones that SUCCEEDED (what actually left). */
  async itemsForClose(tx: TxContext, batchId: string): Promise<{ statuses: string[]; settledMinor: bigint }> {
    const r = await tx.query<{ status: string; n: string; s: string }>(
      `SELECT status::text AS status, count(*)::text AS n, COALESCE(SUM(amount_minor),0)::text AS s
         FROM payouts WHERE batch_id=$1 GROUP BY status`, [batchId]);
    return {
      statuses: r.rows.map((x) => x.status),
      settledMinor: BigInt(r.rows.find((x) => x.status === 'success')?.s ?? '0'),
    };
  }

  /* ---------------- the approval plane (PC-56 TENANT-4b) ---------------- */

  /** Prepare: open a batch in `pending_approval` for ONE tenant and claim that tenant's queued payouts
   *  into it. Runs inside the caller's tenant-scoped tx, so 0143's WITH CHECK policy applies. */
  async insertPending(tx: TxContext, b: {
    id: string; tenantId: string; batchType: string; preparedBy: string;
    cutOffAt: Date; executeAt: Date; checkerThresholdMinor: bigint;
  }): Promise<void> {
    await tx.query(
      `INSERT INTO payout_batches (id, tenant_id, batch_type, total_minor, count, status,
                                   prepared_by, prepared_at, cut_off_at, execute_at, checker_threshold_minor, items_total_minor)
       VALUES ($1,$2,$3,0,0,'pending_approval',$4, now(), $5,$6,$7,0)`,
      [b.id, b.tenantId, b.batchType, b.preparedBy, b.cutOffAt.toISOString(), b.executeAt.toISOString(), b.checkerThresholdMinor.toString()]);
  }

  /** Claim THIS TENANT's queued payouts into a pending batch. Unlike the sweep's claim, the tenant is a
   *  hard predicate: a maker prepares their own organisation's queue and nobody else's. */
  async claimTenantQueuedIntoBatch(tx: TxContext, tenantId: string, batchId: string, opts: { limit: number; maxPriority: number | null }): Promise<Array<{ id: string; amountMinor: bigint; priority: number }>> {
    const r = await tx.query<{ id: string; amount_minor: string; priority: number }>(
      `UPDATE payouts SET batch_id=$2, updated_at=now()
        WHERE id IN (
          SELECT id FROM payouts
           WHERE tenant_id=$1 AND status='queued' AND batch_id IS NULL
                 AND ($4::int IS NULL OR priority <= $4)
                 -- 0143: a payout waiting out its backoff is NOT claimable yet. Without this a requeued
                 -- payout is retried by the next tick, which is a loop, not a backoff.
                 AND (next_retry_at IS NULL OR next_retry_at <= now())
           ORDER BY priority ASC, created_at ASC
           FOR UPDATE SKIP LOCKED LIMIT $3)
        RETURNING id, amount_minor, priority`,
      [tenantId, batchId, opts.limit, opts.maxPriority]);
    return r.rows.map((x) => ({ id: x.id, amountMinor: BigInt(x.amount_minor), priority: Number(x.priority) }));
  }

  /** THE SERVER'S OWN SUM over the claimed rows (W146: "server-verified, not UI math"). Deliberately a
   *  separate query from the claim's RETURNING, so the pre-flight compares two independently-derived
   *  figures rather than one figure with itself. */
  async sumClaimed(tx: TxContext, tenantId: string, batchId: string): Promise<{ sumMinor: bigint; count: number }> {
    const r = await tx.query<{ s: string; n: string }>(
      `SELECT COALESCE(SUM(amount_minor),0)::text AS s, count(*)::text AS n
         FROM payouts WHERE tenant_id=$1 AND batch_id=$2`, [tenantId, batchId]);
    return { sumMinor: BigInt(r.rows[0]?.s ?? '0'), count: Number(r.rows[0]?.n ?? 0) };
  }

  async setItemsTotal(tx: TxContext, tenantId: string, batchId: string, itemsTotalMinor: bigint, count: number): Promise<void> {
    await tx.query(
      `UPDATE payout_batches SET items_total_minor=$3, count=$4, updated_at=now() WHERE id=$2 AND tenant_id=$1`,
      [tenantId, batchId, itemsTotalMinor.toString(), count]);
  }

  async getPendingForUpdate(tx: TxContext, tenantId: string, id: string): Promise<PayoutBatchApprovalRow | null> {
    const r = await tx.query(`SELECT ${COLS} FROM payout_batches WHERE id=$1 AND tenant_id=$2 FOR UPDATE`, [id, tenantId]);
    return r.rows[0] ? toApprovalRow(r.rows[0]) : null;
  }

  /** Record the decision. The status guard in the WHERE is the last line of defence against two checkers
   *  deciding the same batch concurrently — the row lock above is the first. */
  async recordDecision(tx: TxContext, tenantId: string, id: string, d: {
    status: 'approved' | 'rejected'; decidedBy: string; note: string | null; preflight: unknown;
  }): Promise<boolean> {
    const r = await tx.query(
      `UPDATE payout_batches
          SET status=$3, decided_by=$4, decided_at=now(), decision_note=$5, preflight=$6::jsonb, updated_at=now()
        WHERE id=$1 AND tenant_id=$2 AND status='pending_approval'`,
      [id, tenantId, d.status, d.decidedBy, d.note, JSON.stringify(d.preflight ?? null)]);
    return (r.rowCount ?? 0) > 0;
  }

  /* ---------------- the run-batch submit (PC-56 FOLLOW-15 R-1, migration 0272) ---------------- */

  /** The batch the submit is asked about, read UNDER LOCK inside the caller's tenant-scoped tx (RLS: another tenant's id is null). */
  async getForSubmit(tx: TxContext, tenantId: string, id: string): Promise<PayoutBatchApprovalRow | null> {
    const r = await tx.query(`SELECT ${COLS} FROM payout_batches WHERE id=$1 AND tenant_id=$2 FOR UPDATE`, [id, tenantId]);
    return r.rows[0] ? toApprovalRow(r.rows[0]) : null;
  }

  /** Is this person a LIVE member of the tenant that owns the money — an active, undeleted role in it and no open suspension? The
   *  same membership 0272's trigger demands of prepared_by, asked first so the refusal is named (RUN_BATCH_MAKER_NOT_MEMBER). */
  async isLiveMember(tx: TxContext, tenantId: string, userId: string): Promise<boolean> {
    const r = await tx.query<{ ok: boolean }>(
      `SELECT EXISTS (SELECT 1 FROM user_tenant_roles utr
                       WHERE utr.tenant_id=$1 AND utr.user_id=$2 AND utr.is_active AND utr.deleted_at IS NULL)
              AND NOT ${memberSuspendedSql('$1', '$2')} AS ok`, [tenantId, userId]);
    return r.rows[0]?.ok === true;
  }

  /** THE SUBMIT: open → pending_approval with the maker named AND the payout clock set (PC-56 FOLLOW-16 F15-1: cut_off_at / execute_at,
   *  from payoutBatchWindow — the prepare path's own), in ONE persist (0272 / 0273's only shape for this edge). The WHERE re-states the
   *  precondition so a concurrent submit finds nothing to update. */
  async submitRunBatch(tx: TxContext, tenantId: string, id: string, makerUserId: string, win: { cutOffAt: Date; executeAt: Date }): Promise<boolean> {
    const r = await tx.query(
      `UPDATE payout_batches SET status='pending_approval', prepared_by=$3, prepared_at=now(), cut_off_at=$4, execute_at=$5, updated_at=now()
        WHERE id=$1 AND tenant_id=$2 AND status='open' AND prepared_by IS NULL`,
      [id, tenantId, makerUserId, win.cutOffAt.toISOString(), win.executeAt.toISOString()]);
    return (r.rowCount ?? 0) > 0;
  }

  /** Release a batch's claimed payouts back to the free queue (a rejection or an expiry must not leave a
   *  farmer's money pinned to a run that will never execute). */
  async releaseClaims(tx: TxContext, tenantId: string, batchId: string): Promise<number> {
    const r = await tx.query(
      `UPDATE payouts SET batch_id=NULL, updated_at=now()
        WHERE tenant_id=$1 AND batch_id=$2 AND status='queued'`, [tenantId, batchId]);
    return r.rowCount ?? 0;
  }

  /* ---------------- the expiry (PC-56 FOLLOW-17b E-1, migration 0274, behind payout_batch_expiry) ---------------- */

  /** THE CLAIM (kv_relay, the runner's pool; it reads every column of payout_batches since 0143): the pending batches whose cut-off has
   *  passed on the DATABASE clock, undecided. A candidate list only — no lock, no write: each is re-read under its own lock as kv_app,
   *  in its own tenant, and decided by payout-batch.state.ts `expiryStepFor`. Approved batches are never candidates. */
  async findDueForExpiry(tx: TxContext, limit: number): Promise<Array<{ id: string; tenantId: string }>> {
    const r = await tx.query<{ id: string; tenant_id: string }>(
      `SELECT id::text AS id, tenant_id::text AS tenant_id FROM payout_batches
        WHERE status = 'pending_approval' AND tenant_id IS NOT NULL AND cut_off_at IS NOT NULL AND cut_off_at <= now()
        ORDER BY cut_off_at ASC, id ASC LIMIT $1`, [limit]);
    return r.rows.map((x) => ({ id: x.id, tenantId: x.tenant_id }));
  }

  /** The batch the expiry is asked about, read UNDER LOCK inside the tenant's own tx (RLS), with the DATABASE's clock. */
  async lockForExpiry(tx: TxContext, tenantId: string, id: string): Promise<(PayoutBatchApprovalRow & { dbNow: Date }) | null> {
    const r = await tx.query(`SELECT ${COLS}, now() AS db_now FROM payout_batches WHERE id=$1 AND tenant_id=$2 FOR UPDATE`, [id, tenantId]);
    return r.rows[0] ? { ...toApprovalRow(r.rows[0]), dbNow: r.rows[0].db_now } : null;
  }

  /** THE EXPIRY: pending_approval → expired, status and updated_at only (no decision column: nobody decided). The WHERE re-states the
   *  precondition on the database clock, so a batch decided, or not yet due, finds nothing to update. */
  async expirePending(tx: TxContext, tenantId: string, id: string): Promise<boolean> {
    const r = await tx.query(
      `UPDATE payout_batches SET status='expired', updated_at=now()
        WHERE id=$1 AND tenant_id=$2 AND status='pending_approval' AND cut_off_at IS NOT NULL AND cut_off_at <= now()`, [id, tenantId]);
    return (r.rowCount ?? 0) > 0;
  }

  /* ---------------- the stall release (PC-56 FOLLOW-18 D-1, migration 0275, behind payout_batch_stall_release) ---------------- */
  // The never-sent condition and the 72 h grace are written out in each statement below (and in 0275's trigger) — the same five columns
  // as payout-batch.state.ts `neverSent`, the same hours as PAYOUT_BATCH_STALL_GRACE_HOURS; follow18-stall-release.spec.ts compares them.

  /** THE CLAIM (kv_relay, the runner's pool; it reads every column of payout_batches and payouts already — 0143): the SIGNED batches more
   *  than the grace past their execute_at that hold at least one never-sent queued payout. A candidate list only — no lock, no write: each
   *  is re-read under its own lock as kv_app, in its own tenant, and decided by payout-batch.state.ts `stallReleaseFor`. */
  async findStalledForRelease(tx: TxContext, limit: number): Promise<Array<{ id: string; tenantId: string }>> {
    const r = await tx.query<{ id: string; tenant_id: string }>(
      `SELECT b.id::text AS id, b.tenant_id::text AS tenant_id FROM payout_batches b
        WHERE b.status IN ('approved', 'executing') AND b.tenant_id IS NOT NULL AND b.execute_at IS NOT NULL
          AND now() > b.execute_at + interval '72 hours'
          AND EXISTS (SELECT 1 FROM payouts p WHERE p.batch_id = b.id AND p.status = 'queued' AND p.auto_attempts = 0
                         AND p.gateway_payout_id IS NULL AND p.failure_code IS NULL AND p.failure_reason IS NULL AND p.next_retry_at IS NULL)
        ORDER BY b.execute_at ASC, b.id ASC LIMIT $1`, [limit]);
    return r.rows.map((x) => ({ id: x.id, tenantId: x.tenant_id }));
  }

  /** The batch the stall release is asked about, read UNDER LOCK inside the tenant's own tx (RLS), with the DATABASE's clock. The close
   *  locks the same row (SKIP LOCKED), so a batch being released is not closed in the same instant. */
  async lockForStallRelease(tx: TxContext, tenantId: string, id: string): Promise<(PayoutBatchApprovalRow & { dbNow: Date }) | null> {
    const r = await tx.query(`SELECT ${COLS}, now() AS db_now FROM payout_batches WHERE id=$1 AND tenant_id=$2 FOR UPDATE`, [id, tenantId]);
    return r.rows[0] ? { ...toApprovalRow(r.rows[0]), dbNow: r.rows[0].db_now } : null;
  }

  /** The batch's QUEUED payouts with their send marks, locked (FOR UPDATE: the executor's claim skips them while held — SKIP LOCKED — and
   *  a payout it already holds is waited for, then re-read: by then it is `processing` and not here). */
  async queuedItemsForUpdate(tx: TxContext, tenantId: string, batchId: string): Promise<Array<{
    id: string; status: string; autoAttempts: number; gatewayPayoutId: string | null; failureCode: string | null; failureReason: string | null; nextRetryAt: Date | null;
  }>> {
    const r = await tx.query<{ id: string; status: string; auto_attempts: number; gateway_payout_id: string | null; failure_code: string | null; failure_reason: string | null; next_retry_at: Date | null }>(
      `SELECT id::text AS id, status::text AS status, auto_attempts, gateway_payout_id, failure_code, failure_reason, next_retry_at
         FROM payouts WHERE tenant_id=$1 AND batch_id=$2 AND status='queued' ORDER BY id FOR UPDATE`, [tenantId, batchId]);
    return r.rows.map((x) => ({
      id: x.id, status: x.status, autoAttempts: Number(x.auto_attempts), gatewayPayoutId: x.gateway_payout_id ?? null,
      failureCode: x.failure_code ?? null, failureReason: x.failure_reason ?? null, nextRetryAt: x.next_retry_at ?? null,
    }));
  }

  /** THE RELEASE: batch_id → NULL for the named payouts, which STAY queued and unpaid. The WHERE restates the never-sent condition and the
   *  stalled batch on the database clock, so a payout that left the queue, or a batch that closed, in between finds nothing to update.
   *  0275's trigger refuses any other release from a signed batch, for every role — this WHERE is the manners, the trigger the guarantee. */
  async releaseStalled(tx: TxContext, tenantId: string, batchId: string, payoutIds: string[]): Promise<string[]> {
    if (payoutIds.length === 0) return [];
    const r = await tx.query<{ id: string }>(
      `UPDATE payouts SET batch_id=NULL, updated_at=now()
        WHERE tenant_id=$1 AND batch_id=$2 AND id = ANY($3::uuid[]) AND status='queued' AND auto_attempts = 0
          AND gateway_payout_id IS NULL AND failure_code IS NULL AND failure_reason IS NULL AND next_retry_at IS NULL
          AND EXISTS (SELECT 1 FROM payout_batches b WHERE b.id = $2 AND b.tenant_id = $1 AND b.status IN ('approved', 'executing')
                         AND b.execute_at IS NOT NULL AND now() > b.execute_at + interval '72 hours')
        RETURNING id::text AS id`, [tenantId, batchId, payoutIds]);
    return r.rows.map((x) => x.id).sort();
  }

  /** A tenant setting, raw (the shape 0139's refund gate reads its threshold with — one dialect, not two). */
  async settingValue(tx: TxContext, tenantId: string, key: string): Promise<unknown | null> {
    const r = await tx.query(`SELECT value FROM tenant_settings WHERE tenant_id=$1 AND key=$2`, [tenantId, key]);
    return r.rows[0] ? r.rows[0].value : null;
  }

  /** THE BATCH'S PAYEES, with everything the PER-PAYOUT gate already decides — purpose code, that person's
   *  roles with the KYC status of EACH role, whether the destination passed penny verification, and whether
   *  their wallet is frozen. The pre-flight then maps `kycVerdictFor` (domain/payout-kyc.ts) over these rows
   *  rather than re-deciding eligibility in SQL: TENANT-1 established that KYC is per ROLE, not per person,
   *  and a second implementation of that rule in a WHERE clause is how the first one drifts. */
  async batchPayeeGateRows(tx: TxContext, tenantId: string, batchId: string): Promise<Array<{
    payoutId: string; userId: string | null; purposeCode: string; bankVerified: boolean; walletFrozen: boolean;
    roles: Array<{ roleCode: string; kycStatus: string; isActive: boolean }>;
  }>> {
    const r = await tx.query<{
      payout_id: string; user_id: string | null; purpose_code: string;
      bank_verified: boolean; wallet_frozen: boolean; roles: unknown;
    }>(
      `SELECT p.id::text AS payout_id, p.user_id::text AS user_id, lv.code AS purpose_code,
              (kv_bank_account_verified(ba.penny_verified_at, ba.penny_name_result)) AS bank_verified,
              COALESCE(EXISTS (SELECT 1 FROM wallet_accounts wa
                                WHERE wa.owner_kind='user' AND wa.owner_user_id = p.user_id AND wa.is_frozen = true), false) AS wallet_frozen,
              COALESCE((
                SELECT jsonb_agg(jsonb_build_object('roleCode', r2.code, 'kycStatus', kyc_role_effective_status(utr.tenant_id, utr.user_id, r2.code, utr.kyc_status::text), 'isActive', utr.is_active))   -- [PC-56 TENANT-9a] effective (0180)
                  FROM user_tenant_roles utr JOIN roles r2 ON r2.id = utr.role_id
                 WHERE utr.tenant_id = p.tenant_id AND utr.user_id = p.user_id AND utr.deleted_at IS NULL
              ), '[]'::jsonb) AS roles
         FROM payouts p
         JOIN bank_accounts ba ON ba.id = p.bank_account_id
         LEFT JOIN lookup_values lv ON lv.id = p.purpose_id
        WHERE p.tenant_id = $1 AND p.batch_id = $2
        ORDER BY p.priority ASC, p.created_at ASC`,
      [tenantId, batchId]);
    return r.rows.map((x) => ({
      payoutId: x.payout_id, userId: x.user_id, purposeCode: String(x.purpose_code ?? ''),
      bankVerified: Boolean(x.bank_verified), walletFrozen: Boolean(x.wallet_frozen),
      roles: Array.isArray(x.roles) ? (x.roles as Array<{ roleCode: string; kycStatus: string; isActive: boolean }>) : [],
    }));
  }

  /** Which roles may receive money for each purpose present in this batch (0125's declared map). */
  async purposeRoles(tx: TxContext, purposeCodes: string[]): Promise<Record<string, string[]>> {
    if (purposeCodes.length === 0) return {};
    const r = await tx.query<{ purpose_code: string; role_code: string }>(
      `SELECT purpose_code, role_code FROM payout_purpose_roles
        WHERE purpose_code = ANY($1::text[]) AND deleted_at IS NULL ORDER BY purpose_code, role_code`,
      [purposeCodes]);
    return r.rows.reduce<Record<string, string[]>>((acc, x) => {
      (acc[x.purpose_code] ??= []).push(x.role_code);
      return acc;
    }, {});
  }

  /** W145's queue, keyset — the FPO's outbound payouts with everything the row prints. */
  async listTenantPayouts(opts: {
    tenantId: string; statuses?: string[]; cursor?: { c: string; id: string }; limit: number;
  }): Promise<Array<{
    id: string; userId: string | null; purposeCode: string; referenceType: string | null; referenceId: string | null;
    amountMinor: string; currencyCode: string; status: string; priority: number;
    failureCode: string | null; failureReason: string | null; autoAttempts: number; nextRetryAt: Date | null;
    bankLast4: string | null; bankVerified: boolean; payeeName: string | null; payeePhone: string | null;
    batchId: string | null; createdAt: Date;
    /** PC-56 FOLLOW-22 N-2: the producer's durable columns (domain/payout-settlement.ts `producerOf`), for the truthful word only. */
    idempotencyKey: string; ledgerTxnId: string | null;
  }>> {
    const params: unknown[] = [opts.tenantId];
    const p = (v: unknown) => { params.push(v); return `$${params.length}`; };
    let where = `p.tenant_id = $1`;
    if (opts.statuses?.length) where += ` AND p.status::text = ANY(${p(opts.statuses)}::text[])`;
    if (opts.cursor) { const cc = p(opts.cursor.c), ci = p(opts.cursor.id); where += ` AND (p.created_at < ${cc} OR (p.created_at = ${cc} AND p.id < ${ci}))`; }
    const lp = p(opts.limit);
    const r = await this.tenantRead<any>(opts.tenantId,
      `SELECT p.id::text AS id, p.user_id::text AS user_id, lv.code AS purpose_code, p.reference_type,
              p.reference_id::text AS reference_id, p.amount_minor::text AS amount_minor, p.currency_code,
              p.status::text AS status, p.priority, p.failure_code, p.failure_reason,
              p.auto_attempts, p.next_retry_at, ba.account_last4 AS bank_last4,
              (kv_bank_account_verified(ba.penny_verified_at, ba.penny_name_result)) AS bank_verified,
              u.full_name AS payee_name, u.phone AS payee_phone, p.batch_id::text AS batch_id, p.created_at,
              p.idempotency_key, p.ledger_txn_id::text AS ledger_txn_id
         FROM payouts p
         LEFT JOIN bank_accounts ba ON ba.id = p.bank_account_id
         LEFT JOIN lookup_values lv ON lv.id = p.purpose_id
         LEFT JOIN users u ON u.id = p.user_id
        WHERE ${where}
        ORDER BY p.created_at DESC, p.id DESC LIMIT ${lp}`, params);
    return r.rows.map((x: any) => ({
      id: x.id, userId: x.user_id, purposeCode: String(x.purpose_code ?? ''), referenceType: x.reference_type ?? null,
      referenceId: x.reference_id ?? null, amountMinor: x.amount_minor, currencyCode: x.currency_code,
      status: x.status, priority: Number(x.priority), failureCode: x.failure_code ?? null,
      failureReason: x.failure_reason ?? null, autoAttempts: Number(x.auto_attempts ?? 0),
      nextRetryAt: x.next_retry_at ?? null, bankLast4: x.bank_last4 ?? null, bankVerified: Boolean(x.bank_verified),
      payeeName: x.payee_name ?? null, payeePhone: x.payee_phone ?? null, batchId: x.batch_id ?? null, createdAt: x.created_at,
      idempotencyKey: String(x.idempotency_key ?? ''), ledgerTxnId: x.ledger_txn_id ?? null,
    }));
  }

  /** W145's tab counts, one query, tenant-scoped. */
  async countsByStatus(tenantId: string): Promise<Record<string, number>> {
    const r = await this.tenantRead<{ status: string; n: string }>(tenantId,
      `SELECT status::text AS status, count(*)::text AS n FROM payouts WHERE tenant_id=$1 GROUP BY 1`, [tenantId]);
    return r.rows.reduce<Record<string, number>>((a, x) => { a[x.status] = Number(x.n); return a; }, {});
  }

  /** W145's "Retry" (W2443–W2445's chain): requeue ONE failed payout with its backoff recorded. The status
   *  move is the state machine's `failed -> queued` edge; the attempt counter and the next-attempt time are
   *  0143's columns, without which "auto-retry with backoff" could not exist. */
  async requeueFailed(tx: TxContext, tenantId: string, payoutId: string, nextRetryAt: Date): Promise<boolean> {
    const r = await tx.query(
      `UPDATE payouts
          SET status='queued', batch_id=NULL, auto_attempts = auto_attempts + 1,
              next_retry_at=$3, updated_at=now()
        WHERE id=$2 AND tenant_id=$1 AND status='failed'`,
      [tenantId, payoutId, nextRetryAt.toISOString()]);
    return (r.rowCount ?? 0) > 0;
  }

  async getPayoutForRetry(tx: TxContext, tenantId: string, payoutId: string): Promise<{ id: string; status: string; failureCode: string | null; autoAttempts: number; updatedAt: Date } | null> {
    const r = await tx.query<{ id: string; status: string; failure_code: string | null; auto_attempts: number; updated_at: Date }>(
      `SELECT id::text AS id, status::text AS status, failure_code, auto_attempts, updated_at
         FROM payouts WHERE id=$2 AND tenant_id=$1 FOR UPDATE`, [tenantId, payoutId]);
    const x = r.rows[0];
    return x ? { id: x.id, status: x.status, failureCode: x.failure_code ?? null, autoAttempts: Number(x.auto_attempts ?? 0), updatedAt: x.updated_at } : null;
  }

  /**
   * PC-56 TENANT-7d-money · FOUND ON THE WAY IN. Every tenant-scoped read below ran on `pools.replica(0)` RAW — a pooled
   * connection with NO `app.tenant_id` — against `payout_batches`, which 0143 put under RLS (`payout_batches_read USING
   * tenant_id = current_tenant_id()`). For `kv_app` that SELECT returns NO ROWS, so `decide` answered "batch not found"
   * for the batch `prepare` had just written and W146's review read nothing (proven live by this wave's suite; 4b's
   * specs mocked this repository). The replica read now runs the way `PgReadReplicaProvider.forTenant` does — a
   * READ ONLY transaction with the tenant set LOCAL — so RLS isolates rather than blinds.
   */
  private async tenantRead<T = any>(tenantId: string, sql: string, params: readonly unknown[]): Promise<{ rows: T[]; rowCount: number }> {
    const client = await this.pools.replica(0).connect();
    try {
      await client.query('BEGIN READ ONLY');
      await client.query(`SELECT set_config('app.tenant_id', $1, true)`, [tenantId]);
      const r = await client.query(sql, params as unknown[]);
      await client.query('COMMIT');
      return { rows: r.rows as T[], rowCount: r.rowCount ?? 0 };
    } catch (e) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw e;
    } finally {
      client.release();
    }
  }

  // --- reads (replica, CQRS) — tenant-scoped since PC-56 TENANT-4b ---
  async getById(tenantId: string, id: string): Promise<PayoutBatch | null> {
    const r = await this.tenantRead(tenantId, `SELECT ${COLS} FROM payout_batches WHERE id=$1 AND tenant_id=$2`, [id, tenantId]);
    return r.rows[0] ? toDomain(r.rows[0]) : null;
  }

  async getApprovalById(tenantId: string, id: string): Promise<PayoutBatchApprovalRow | null> {
    const r = await this.tenantRead(tenantId, `SELECT ${COLS} FROM payout_batches WHERE id=$1 AND tenant_id=$2`, [id, tenantId]);
    return r.rows[0] ? toApprovalRow(r.rows[0]) : null;
  }

  async list(opts: { tenantId: string; status?: PayoutBatchStatus; batchType?: string; cursor?: { c: string; id: string }; limit: number }): Promise<PayoutBatch[]> {
    const params: unknown[] = [];
    const p = (v: unknown) => { params.push(v); return `$${params.length}`; };
    let where = `tenant_id=${p(opts.tenantId)}`;
    if (opts.status) where += ` AND status=${p(opts.status)}`;
    if (opts.batchType) where += ` AND batch_type=${p(opts.batchType)}`;
    if (opts.cursor) { const cc = p(opts.cursor.c), ci = p(opts.cursor.id); where += ` AND (created_at < ${cc} OR (created_at=${cc} AND id < ${ci}))`; }
    const lp = p(opts.limit);
    const r = await this.tenantRead(opts.tenantId, `SELECT ${COLS} FROM payout_batches WHERE ${where} ORDER BY created_at DESC, id DESC LIMIT ${lp}`, params);
    return r.rows.map(toDomain);
  }
}
