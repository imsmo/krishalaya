// modules/payments/repositories/payout.repository.ts
// All SQL for the payouts aggregate (tenant_id in EVERY query — Law 1; RLS is the net).
// The worker's payout-execution job claims due payouts with FOR UPDATE SKIP LOCKED (next wave).
import { Inject, Injectable } from '@nestjs/common';
import { READ_REPLICA, ReadReplicaProvider } from '../../../core/database/read-replica.provider';
import { TxContext } from '../../../core/database/unit-of-work';
import { servableTranslation } from '../../../core/database/translation-visibility';
import { Payout } from '../domain/payout.entity';
import { RoleKyc } from '../domain/payout-kyc';
import { PayoutStatus } from '../domain/payout.state';

const COLS = `id, tenant_id, user_id, bank_account_id, purpose_id, reference_type, reference_id, amount_minor,
  currency_code, status, priority, provider_code, gateway_payout_id, idempotency_key, failure_code,
  failure_reason, ledger_txn_id, batch_id, created_at`;
const big = (v: any) => BigInt(v);

function toDomain(r: any): Payout {
  return Payout.rehydrate({
    id: r.id, tenantId: r.tenant_id, userId: r.user_id, bankAccountId: r.bank_account_id, purposeId: r.purpose_id,
    referenceType: r.reference_type, referenceId: r.reference_id, amountMinor: big(r.amount_minor), currencyCode: r.currency_code,
    status: r.status as PayoutStatus, priority: r.priority, providerCode: r.provider_code, gatewayPayoutId: r.gateway_payout_id,
    idempotencyKey: r.idempotency_key, failureCode: r.failure_code, failureReason: r.failure_reason, ledgerTxnId: r.ledger_txn_id,
    batchId: r.batch_id, createdAt: r.created_at,
  });
}

@Injectable()
export class PayoutRepository {
  constructor(@Inject(READ_REPLICA) private readonly replica: ReadReplicaProvider) {}

  /** Bank account must belong to the user (and tenant). Prevents paying out to someone else's bank. */
  async bankAccountBelongsTo(tx: TxContext, tenantId: string, userId: string, bankAccountId: string): Promise<boolean> {
    const r = await tx.query(`SELECT 1 FROM bank_accounts WHERE id=$1 AND user_id=$2 AND (tenant_id=$3 OR tenant_id IS NULL)`, [bankAccountId, userId, tenantId]);
    return (r.rowCount ?? 0) > 0;
  }

  /**
   * The caller's roles in this tenant, each with the KYC status that belongs to THAT role.
   *
   * **THIS REPLACES A GATE THAT WAS WRONG IN THE PERMISSIVE DIRECTION (PC-56 TENANT-1).** The old
   * `callerKycVerified` returned true "as soon as the caller has kyc_status='verified' on ANY of their active roles" —
   * its own comment said so — while W153 states the platform's rule as "KYC is per role, not per person". So a member
   * verified as a WORKER could draw a SETTLEMENT payout: crop sale proceeds on the strength of a wage-receipt check.
   * The schema had it right since 0003 (`user_tenant_roles.kyc_status` is per person × tenant × role); the money path
   * collapsed it.
   *
   * Returns the rows rather than a boolean, because the refusal has to be able to NAME the role and status — "KYC
   * required" with nothing attached is a refusal a field officer cannot act on and a member cannot fix. Run inside the
   * caller's tx so the check and the debit that follows see one snapshot (Law 4).
   */
  async callerRoleKyc(tx: TxContext, tenantId: string, userId: string): Promise<RoleKyc[]> {
    const r = await tx.query<{ role_code: string; kyc_status: string; is_active: boolean }>(
      // [PC-56 TENANT-9a] F-3: the EFFECTIVE status — a role whose every evidencing document has lapsed reads `expired`
      // here even before the expiry job runs (0180 `kyc_role_effective_status`). [money gate: founder review owed, Law 9]
      `SELECT r.code AS role_code, kyc_role_effective_status(utr.tenant_id, utr.user_id, r.code, utr.kyc_status::text) AS kyc_status, utr.is_active
         FROM user_tenant_roles utr
         JOIN roles r ON r.id = utr.role_id
        WHERE utr.tenant_id = $1 AND utr.user_id = $2 AND utr.deleted_at IS NULL`,
      [tenantId, userId]);
    return r.rows.map((x) => ({ roleCode: String(x.role_code), kycStatus: String(x.kyc_status), isActive: Boolean(x.is_active) }));
  }

  /**
   * Which roles may receive money for this purpose (0125's declared map).
   *
   * **AN EMPTY RESULT IS MEANINGFUL AND IS NOT AN ERROR**: it means the purpose is unmapped, and the domain turns that
   * into the STRICTEST reading (every active role verified) rather than the permissive one. A map read that failed open
   * would rebuild the defect this whole change exists to remove.
   */
  async rolesForPurpose(tx: TxContext, purposeCode: string): Promise<string[]> {
    const r = await tx.query<{ role_code: string }>(
      `SELECT role_code FROM payout_purpose_roles WHERE purpose_code = $1 AND deleted_at IS NULL ORDER BY role_code`,
      [purposeCode]);
    return r.rows.map((x) => String(x.role_code));
  }

  async resolvePurposeId(tx: TxContext, code: string): Promise<string | null> {
    const r = await tx.query<{ id: string }>(`SELECT id FROM lookup_values WHERE type_code='payout_purpose' AND tenant_id IS NULL AND code=$1 AND is_active=true`, [code]);
    return r.rows[0]?.id ?? null;
  }

  /** KV-BL-023: locale-resolved labels for the (tiny, ~5-row) `payout_failure_reason` lookup_values vocabulary —
   *  bucket code → display name, platform + this tenant's own values (a tenant row shadows a platform row of the
   *  same code), same COALESCE(translations.text, default_name) resolution LookupsService.values() uses — including,
   *  since PC-56 ADMIN-3b, the same `servableTranslation()` predicate, so an unreviewed machine draft never becomes the
   *  label on somebody's failed payout. Loaded
   *  once per list()/getById() call (the vocabulary is tiny and bounded — no per-row query, no cache needed). */
  async failureReasonLabels(tenantId: string, lang: string): Promise<Map<string, string>> {
    const lc = (lang || 'en').trim().toLowerCase().split(/[-_]/)[0] || 'en';
    const r = await this.replica.forTenant(tenantId).query<{ code: string; name: string }>(
      `WITH v AS (
         SELECT DISTINCT ON (lv.code) lv.id, lv.code, lv.default_name
           FROM lookup_values lv
          WHERE lv.type_code = 'payout_failure_reason' AND lv.is_active = true AND (lv.tenant_id IS NULL OR lv.tenant_id = $1)
          ORDER BY lv.code, (lv.tenant_id IS NULL)
       )
       SELECT v.code, COALESCE(t.text, v.default_name) AS name
         FROM v
         LEFT JOIN translations t
           ON t.entity_type = 'lookup_value' AND t.entity_id = v.id AND t.field = 'name' AND t.language_code = $2
           AND ${servableTranslation('t')}`,
      [tenantId, lc]);
    return new Map(r.rows.map((x) => [x.code, x.name]));
  }

  /** Insert a queued payout. Idempotent at the unique idempotency_key (returns existing id on replay). */
  async insertIdempotent(tx: TxContext, p: Payout): Promise<{ id: string; replayed: boolean }> {
    const v = p.toProps();
    const ins = await tx.query<{ id: string }>(
      `INSERT INTO payouts (id, tenant_id, user_id, bank_account_id, purpose_id, reference_type, reference_id, amount_minor,
        currency_code, status, priority, provider_code, idempotency_key, ledger_txn_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) ON CONFLICT (idempotency_key) DO NOTHING RETURNING id`,
      [v.id, v.tenantId, v.userId, v.bankAccountId, v.purposeId, v.referenceType, v.referenceId, v.amountMinor.toString(),
       v.currencyCode, v.status, v.priority, v.providerCode, v.idempotencyKey, v.ledgerTxnId]);
    if (ins.rows[0]) return { id: ins.rows[0].id, replayed: false };
    const prior = await tx.query<{ id: string }>(`SELECT id FROM payouts WHERE idempotency_key=$1`, [v.idempotencyKey]);
    return { id: prior.rows[0].id, replayed: true };
  }

  /** THE ₹1 GATE'S READ (PC-56 FOLLOW-1a). The database answers `verified` with 0255's `kv_bank_account_verified()` — never a
   *  second copy of the rule here — and `active` with `deleted_at IS NULL`. `destinationVerdict` (domain/payout-destination.ts)
   *  decides. Read inside the caller's tx (request: before the debit; execute: under the payout's row lock). Null = no row. */
  async destinationGate(tx: TxContext, tenantId: string, bankAccountId: string): Promise<{ verified: boolean; active: boolean } | null> {
    const r = await tx.query<{ verified: boolean; active: boolean }>(
      `SELECT kv_bank_account_verified(penny_verified_at, penny_name_result) AS verified, (deleted_at IS NULL) AS active
         FROM bank_accounts WHERE id=$1 AND (tenant_id=$2 OR tenant_id IS NULL)`,
      [bankAccountId, tenantId]);
    const x = r.rows[0];
    return x ? { verified: x.verified === true, active: x.active === true } : null;
  }

  /** The gateway fund-account token for a payout's bank account (never raw bank details). */
  /** The last four digits of the payee's bank account, for the `payout.credited` notification body.
   *
   *  PC-56 ADMIN-6b. Four digits and nothing else — a notification payload is read by every handler subscribed to the
   *  event and persisted in `notifications`, so it is the last place a full account number should appear. Returns null
   *  rather than throwing when the account is a UPI id with no `account_last4`: a message that says "sent to your bank
   *  account ending —" is worse than one that omits the clause, and the template's `{{last4}}` renders empty. */
  async bankLast4(tx: TxContext, tenantId: string, bankAccountId: string): Promise<string | null> {
    const r = await tx.query<{ account_last4: string | null }>(
      `SELECT account_last4 FROM bank_accounts WHERE id=$1 AND (tenant_id=$2 OR tenant_id IS NULL)`,
      [bankAccountId, tenantId]);
    return r.rows[0]?.account_last4 ?? null;
  }

  async fundAccountRef(tx: TxContext, tenantId: string, bankAccountId: string): Promise<string | null> {
    const r = await tx.query<{ vault_ref: string }>(`SELECT vault_ref FROM bank_accounts WHERE id=$1 AND (tenant_id=$2 OR tenant_id IS NULL)`, [bankAccountId, tenantId]);
    return r.rows[0]?.vault_ref ?? null;
  }

  /** Atomically claim up to `limit` QUEUED payouts (any tenant) → mark 'processing' so no other
   *  worker re-executes them. Runs on the privileged relay/worker connection. Highest priority first.
   *
   *  PC-56 ADMIN-6b — **THE BATCH APPROVAL GATE, AND UNTIL NOW THIS QUERY DID NOT KNOW BATCHES EXISTED.**
   *  It was `WHERE status='queued'` and nothing else. W066's subtitle is "every batch checker-approved before
   *  execution" and W067 renders "Approve & execute" with maker ≠ checker enforced — over a claim that would already
   *  have disbursed every payout in the batch on whichever 5-minute tick came first. An operator pressing Approve
   *  would have believed they were the gate.
   *
   *  AN UNBATCHED PAYOUT IS STILL CLAIMED, and that is a deliberate line rather than an omission. A farmer requesting
   *  their own wallet withdrawal is instructing us about their own money — KYC-gated at request, funded from their own
   *  reserved balance. Requiring a Krishalaya employee to approve a labourer's own wages leaving their own wallet is a
   *  control that protects nobody and blocks the thing the platform is for. What needs two people is a BATCH: money
   *  the platform moves on many people's behalf in one act.
   *
   *  THE `EXISTS` IS THE SECOND LINE OF DEFENCE, NOT THE ONLY ONE. 0114 puts the same rule in a BEFORE UPDATE trigger
   *  on `payouts`, because a money gate living in one repository method is one careless query away from being gone and
   *  no CHECK constraint can reach another table. This clause exists so the claim SKIPS an unapproved payout quietly
   *  (leaving it queued for the next tick) instead of the trigger raising and aborting the whole claim transaction —
   *  which would take every other payout in the tick down with it. The trigger is the guarantee; this is the manners.
   *
   *  'executing' passes as well as 'approved' because the batch close (`PayoutBatchService.closeFinished`, PC-56 FOLLOW-1a)
   *  moves a finished batch `approved → executing → executed` in one transaction, and a payout a webhook or an operator
   *  requeues must not be stranded by a batch that is mid-close. (This comment used to justify the clause by
   *  `PayoutBatchService.runBatch`, which could never reach 'executing' — 0174's evidence CHECK refused it — and was
   *  deleted in FOLLOW-1a, founder D-3.)
   *
   *  PC-56 FOLLOW-1a · TWO MORE MANNERS, each the twin of a 0257 trigger refusal (the guarantee):
   *   • THE BATCH PAYS AT ITS `execute_at` AND NOT BEFORE (founder D-4), on the DATABASE clock `now()`. A NULL execute_at
   *     means "as soon as approved" — `executionVerdict` (domain/payout-approval.ts) says the same. The batch was claimed
   *     on the next 5-minute tick after approval whatever time the maker set and the checker signed.
   *   • THE DESTINATION PASSES THE ₹1 GATE (founder D-1/D-2): `kv_bank_account_verified()` and still active. No purpose
   *     is exempt. An unverified destination is SKIPPED (left queued, money still reserved) rather than aborting the tick. */
  async claimQueued(systemTx: TxContext, limit: number): Promise<Array<{ id: string; tenantId: string }>> {
    const r = await systemTx.query<{ id: string; tenant_id: string }>(
      `UPDATE payouts SET status='processing', updated_at=now()
        WHERE id IN (
          SELECT p.id FROM payouts p
           WHERE p.status='queued'
             AND (p.batch_id IS NULL
                  OR EXISTS (SELECT 1 FROM payout_batches b
                              WHERE b.id = p.batch_id AND b.status IN ('approved','executing')
                                AND (b.execute_at IS NULL OR b.execute_at <= now())))
             -- PC-56 FOLLOW-1a (0257): the destination must pass the ₹1 gate — the trigger refuses it otherwise. Read through
             -- 0257's definer lookup: this runs as kv_relay, which holds no privilege on bank_accounts (0078) and must not.
             AND kv_payout_destination_verified(p.bank_account_id)
             -- PC-56 FOLLOW-1a · FOUND ON THE WAY: a payout the W145 console requeued (failed -> queued, batch_id cleared,
             -- next_retry_at = its backoff, 0143) was claimed again on the very next tick here — a loop, not a backoff. The
             -- batch claims always respected it; the claim that actually moves the money now does too. Refuses more only.
             AND (p.next_retry_at IS NULL OR p.next_retry_at <= now())
             -- PC-56 TENANT-7d-money (0174): a purpose whose lookup meta declares rides_batch (course_royalty) is NEVER
             -- claimed unbatched — the trigger would refuse it anyway; this is the manners, as above.
             AND (p.batch_id IS NOT NULL
                  OR NOT EXISTS (SELECT 1 FROM lookup_values lv WHERE lv.id = p.purpose_id AND COALESCE((lv.meta->>'rides_batch')::boolean, false)))
           ORDER BY p.priority ASC, p.created_at ASC
           FOR UPDATE SKIP LOCKED LIMIT $1)
        RETURNING id, tenant_id`, [limit]);
    return r.rows.map((x) => ({ id: x.id, tenantId: x.tenant_id }));
  }

  /* PC-56 FOLLOW-17 E-2 (F16-5): `awaitingApproval(systemTx)` is deleted. It was a raw cross-tenant SUM over payouts joined to
   * payout_batches with no tenant predicate (the shape FOLLOW-16 removed from admin-api), and nothing called it (FOLLOW-2b).
   * The held-payout gauges are the worker's kv_payout_held{reason}; the platform's per-tenant figure is platform_payout_batch_summary(). */

  /** Promote a labour booking's still-QUEUED payouts into the wage priority lane (lower number =
   *  disbursed first). In-module table only (Law 11 — payments never reads labour's tables); scoped
   *  to the tenant + booking reference. Idempotent: only lowers priority still above the lane.
   *  Returns the number of payouts promoted. */
  async promoteToWageLane(tx: TxContext, tenantId: string, bookingId: string, lanePriority: number): Promise<number> {
    const r = await tx.query(
      `UPDATE payouts SET priority=$3, updated_at=now()
        WHERE tenant_id=$1 AND reference_type='labour_booking' AND reference_id=$2 AND status='queued' AND priority > $3`,
      [tenantId, bookingId, lanePriority]);
    return r.rowCount ?? 0;
  }

  async getForUpdate(tx: TxContext, tenantId: string, id: string): Promise<Payout | null> {
    const r = await tx.query(`SELECT ${COLS} FROM payouts WHERE id=$1 AND tenant_id=$2 FOR UPDATE`, [id, tenantId]);
    return r.rows[0] ? toDomain(r.rows[0]) : null;
  }

  /** Lock a payout by its gateway (RazorpayX) id within the signed-notes tenant — used by the async
   *  payout webhook to confirm processing→success/reverse. tenant_id scoped (the webhook runs in the
   *  signature-verified tenant context). */
  async getByGatewayIdForUpdate(tx: TxContext, tenantId: string, gatewayPayoutId: string): Promise<Payout | null> {
    const r = await tx.query(`SELECT ${COLS} FROM payouts WHERE gateway_payout_id=$1 AND tenant_id=$2 FOR UPDATE`, [gatewayPayoutId, tenantId]);
    return r.rows[0] ? toDomain(r.rows[0]) : null;
  }

  /** PC-56 FOLLOW-19 R-2 · THE RECONCILIATION CANDIDATES (kv_relay, cross-tenant, READ ONLY — no lock, no write as kv_relay; kv_relay already
   *  reads payouts). A payout is a candidate while it is `processing` and has rested there at least `graceMinutes` — measured from
   *  `updated_at`, which the claim sets and nothing writes while a payout is processing (reconciliation itself writes nothing to a payout it
   *  leaves processing, so the worker's stuck-processing alarms keep their clock). Oldest first; bounded. */
  async findStaleProcessing(systemTx: TxContext, graceMinutes: number, limit: number): Promise<Array<{ id: string; tenantId: string }>> {
    const r = await systemTx.query<{ id: string; tenant_id: string }>(
      `SELECT id::text AS id, tenant_id::text AS tenant_id FROM payouts WHERE status = 'processing' AND updated_at <= now() - make_interval(mins => $1) ORDER BY updated_at ASC, id ASC LIMIT $2`,
      [graceMinutes, limit]);
    return r.rows.map((x) => ({ id: x.id, tenantId: x.tenant_id }));
  }

  /** PC-56 FOLLOW-19 R-2 · lock one payout for reconciliation (kv_app, under RLS), with how long it has been processing on the DB clock. */
  async lockForRecon(tx: TxContext, tenantId: string, id: string): Promise<{ payout: Payout; ageMinutes: number } | null> {
    const r = await tx.query(
      `SELECT ${COLS}, floor(EXTRACT(EPOCH FROM (now() - updated_at)) / 60)::int AS age_minutes FROM payouts WHERE id=$1 AND tenant_id=$2 FOR UPDATE`,
      [id, tenantId]);
    return r.rows[0] ? { payout: toDomain(r.rows[0]), ageMinutes: Number((r.rows[0] as any).age_minutes) } : null;
  }

  /** PC-56 FOLLOW-19 R-2 · has reconciliation already raised its one escalation for this payout? (audit_log is append-only; pruned to the
   *  partitions since the payout was created.) */
  async reconEscalated(tx: TxContext, tenantId: string, payoutId: string, since: Date, action: string): Promise<boolean> {
    const r = await tx.query(
      `SELECT 1 FROM audit_log WHERE tenant_id=$1 AND entity_type='payout' AND entity_id=$2 AND action=$3 AND created_at >= $4 LIMIT 1`,
      [tenantId, payoutId, action, since]);
    return (r.rowCount ?? r.rows.length) > 0;
  }

  /** Persist mutable payout fields after a transition (status/gateway id/failure/ledger link). */
  async update(tx: TxContext, p: Payout): Promise<void> {
    const v = p.toProps();
    await tx.query(
      `UPDATE payouts SET status=$3, gateway_payout_id=$4, failure_code=$5, failure_reason=$6, ledger_txn_id=$7, updated_at=now()
        WHERE id=$1 AND tenant_id=$2`,
      [v.id, v.tenantId, v.status, v.gatewayPayoutId, v.failureCode, v.failureReason, v.ledgerTxnId]);
  }

  async getVisible(tenantId: string, id: string, viewerUserId: string, canModerate: boolean): Promise<Payout | null> {
    const r = await this.replica.forTenant(tenantId).query(
      `SELECT ${COLS} FROM payouts WHERE id=$1 AND tenant_id=$2 AND ($3=true OR user_id=$4)`, [id, tenantId, canModerate, viewerUserId]);
    return r.rows[0] ? toDomain(r.rows[0]) : null;
  }

  async listForUser(tenantId: string, userId: string, opts: { cursor?: { c: string; id: string }; limit: number }): Promise<Payout[]> {
    const params: unknown[] = [tenantId, userId];
    let where = `tenant_id=$1 AND user_id=$2`;
    const p = (v: unknown) => { params.push(v); return `$${params.length}`; };
    if (opts.cursor) { const cc = p(opts.cursor.c), ci = p(opts.cursor.id); where += ` AND (created_at < ${cc} OR (created_at=${cc} AND id < ${ci}))`; }
    const lp = p(opts.limit);
    const r = await this.replica.forTenant(tenantId).query(`SELECT ${COLS} FROM payouts WHERE ${where} ORDER BY created_at DESC, id DESC LIMIT ${lp}`, params);
    return r.rows.map(toDomain);
  }
}
