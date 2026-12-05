// modules/identity/repositories/ekyc-session.repository.ts
// All SQL for the ekyc_sessions aggregate (tenant_id in EVERY query — Law 1; RLS is the net). Writes are
// optimistic-locked on `version`. NEVER stores/returns a raw id, OTP, nonce or vault ref — masked + last-4 + nonce HASH only.
import { Inject, Injectable } from '@nestjs/common';
import { READ_REPLICA, ReadReplicaProvider } from '../../../core/database/read-replica.provider';
import { TxContext } from '../../../core/database/unit-of-work';
import { EkycSession, EkycDoc, EkycFlow } from '../domain/ekyc-session.entity';
import { EkycSessionStatus } from '../domain/ekyc-session.state';
import { ConcurrencyError } from '../domain/identity.errors';

const COLS = `id, tenant_id, user_id, doc_type, flow, provider_code, provider_ref, consent_id, encode(state_hash, 'hex') AS state_hash_hex,
  masked_id, last4, name_match, otp_required, attempts, status, failure_reason, valid_until, expires_at, verified_at, cost_paise, version`;

function toDomain(r: any): EkycSession {
  return EkycSession.rehydrate({
    id: r.id, tenantId: r.tenant_id, userId: r.user_id, docType: r.doc_type as EkycDoc, flow: (r.flow ?? 'otp') as EkycFlow,
    providerCode: r.provider_code, providerRef: r.provider_ref, consentId: r.consent_id ?? null, stateHash: r.state_hash_hex ?? null,
    maskedId: r.masked_id ?? null, last4: r.last4 ?? null, nameMatch: r.name_match, otpRequired: r.otp_required,
    attempts: r.attempts, status: r.status as EkycSessionStatus, failureReason: r.failure_reason, validUntil: r.valid_until,
    expiresAt: r.expires_at, verifiedAt: r.verified_at, costPaise: r.cost_paise == null ? null : Number(r.cost_paise), version: r.version,
  });
}

@Injectable()
export class EkycSessionRepository {
  constructor(@Inject(READ_REPLICA) private readonly replica: ReadReplicaProvider) {}

  async insert(tx: TxContext, s: EkycSession): Promise<void> {
    const v = s.toProps();
    await tx.query(
      `INSERT INTO ekyc_sessions (id, tenant_id, user_id, doc_type, flow, provider_code, provider_ref, masked_id, last4,
         otp_required, attempts, status, expires_at, version, created_by, consent_id, state_hash, cost_paise)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$3,$15, CASE WHEN $16::text IS NULL THEN NULL ELSE decode($16::text, 'hex') END, $17)`,
      [v.id, v.tenantId, v.userId, v.docType, v.flow, v.providerCode, v.providerRef, v.maskedId, v.last4,
       v.otpRequired, v.attempts, v.status, v.expiresAt, v.version, v.consentId, v.stateHash, v.costPaise]);
  }

  /** The live (open) session for the user+docType, if any — enforces the one-in-flight rule in-app. */
  async findOpen(tx: TxContext, tenantId: string, userId: string, docType: string): Promise<EkycSession | null> {
    const r = await tx.query(
      `SELECT ${COLS} FROM ekyc_sessions WHERE tenant_id=$1 AND user_id=$2 AND doc_type=$3
          AND status IN ('pending','created','redirected','callback_received') FOR UPDATE`,
      [tenantId, userId, docType]);
    return r.rows[0] ? toDomain(r.rows[0]) : null;
  }

  /** Anti-IDOR: lock the session by id AND the calling user — another user (or tenant) gets null → 404. */
  async getOwnedForUpdate(tx: TxContext, tenantId: string, id: string, userId: string): Promise<EkycSession | null> {
    const r = await tx.query(
      `SELECT ${COLS} FROM ekyc_sessions WHERE id=$1 AND tenant_id=$2 AND user_id=$3 FOR UPDATE`, [id, tenantId, userId]);
    return r.rows[0] ? toDomain(r.rows[0]) : null;
  }

  /** By id within the tenant (the callback path: the tenant came from the definer lookup on the vendor ref). */
  async getForUpdate(tx: TxContext, tenantId: string, id: string): Promise<EkycSession | null> {
    const r = await tx.query(`SELECT ${COLS} FROM ekyc_sessions WHERE id=$1 AND tenant_id=$2 FOR UPDATE`, [id, tenantId]);
    return r.rows[0] ? toDomain(r.rows[0]) : null;
  }

  /** The unauthenticated callback's ONE cross-tenant question (0255's definer): whose session is this vendor ref? */
  async contextForProviderRef(tx: TxContext, providerCode: string, providerRef: string): Promise<{ tenantId: string; sessionId: string } | null> {
    const r = await tx.query<{ tenant_id: string; session_id: string }>(
      `SELECT tenant_id, session_id FROM ekyc_session_context_for_provider_ref($1, $2)`, [providerCode, providerRef]);
    return r.rows[0] ? { tenantId: r.rows[0].tenant_id, sessionId: r.rows[0].session_id } : null;
  }

  /** A platform setting (jsonb) through `kv_platform_setting` — the name rule (D-13). */
  async setting(tx: TxContext, key: string): Promise<unknown> {
    const r = await tx.query<{ v: unknown }>(`SELECT kv_platform_setting($1) AS v`, [key]);
    return r.rows[0]?.v ?? null;
  }

  /** Persist state/attempts/verify stamp, bumping version (optimistic lock). */
  async update(tx: TxContext, s: EkycSession): Promise<void> {
    const v = s.toProps();
    const r = await tx.query(
      `UPDATE ekyc_sessions SET status=$3::text, attempts=$4, name_match=$5, failure_reason=$6, valid_until=$7,
         verified_at=$8, masked_id=$10, last4=$11,
         redirected_at = CASE WHEN $3::text = 'redirected' AND redirected_at IS NULL THEN now() ELSE redirected_at END,
         callback_at = CASE WHEN $3::text = 'callback_received' AND callback_at IS NULL THEN now() ELSE callback_at END,
         version=version+1, updated_at=now()
       WHERE id=$1 AND tenant_id=$2 AND version=$9`,
      [v.id, v.tenantId, v.status, v.attempts, v.nameMatch, v.failureReason, v.validUntil, v.verifiedAt, v.version, v.maskedId, v.last4]);
    if (r.rowCount === 0) throw new ConcurrencyError('ekyc_session', v.id);
  }

  /** Owner's recent sessions (keyset on created_at,id — never OFFSET). Masked-only fields. */
  async listForUser(tenantId: string, userId: string, opts: { cursor?: { c: string; id: string }; limit: number }): Promise<EkycSession[]> {
    const params: unknown[] = [tenantId, userId];
    let where = `tenant_id=$1 AND user_id=$2 AND deleted_at IS NULL`;
    const p = (val: unknown) => { params.push(val); return `$${params.length}`; };
    if (opts.cursor) { const cc = p(opts.cursor.c), ci = p(opts.cursor.id); where += ` AND (created_at < ${cc} OR (created_at=${cc} AND id < ${ci}))`; }
    const lp = p(opts.limit);
    const r = await this.replica.forTenant(tenantId).query(`SELECT ${COLS}, created_at FROM ekyc_sessions WHERE ${where} ORDER BY created_at DESC, id DESC LIMIT ${lp}`, params);
    return r.rows.map(toDomain);
  }
}
