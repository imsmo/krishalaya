// apps/admin-api/src/modules/ops-notices/ops-notices.service.ts · PC-56 FOLLOW-2b (survey_follow2 item 2, founder N-Q1).
//
// `platform_ops_notices` is the platform's only in-app alert queue (0200; widened by 0252 and 0259). Two defects made half of it
// invisible and none of it closable:
//   • the only reader (setup-calls-ops `notices()`) INNER JOINed tenants, so every PLATFORM notice — tenant_id NULL:
//     sms_budget_80, sms_budget_100, notification_failed_final, order_dispute_unpausable — was dropped;
//   • acknowledge existed only for `setup_call_requested`, inside schedule/cancel, so a platform notice could never be closed.
// This reader LEFT JOINs (a platform notice has organisation null and scope 'platform'), and acknowledge works for EVERY kind:
// one transaction, the row locked, one audit row, a second acknowledge refused by name (409) rather than silently re-stamped.
// The summary is PII-free by 0200/0252/0259's CHECK; it is returned as stored (the console prints its keys, never a free text).
import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { AdminPool } from '../../core/database/admin-pool';
import { AdminAuditWriter } from '../../core/audit/admin-audit.writer';
import { AdminRequestContext } from '../../core/auth/admin-auth.guard';

export const OPS_NOTICE_SCOPES = ['all', 'platform', 'tenant'] as const;
export type OpsNoticeScope = (typeof OPS_NOTICE_SCOPES)[number];

export interface OpsNotice {
  id: string; kind: string; scope: 'platform' | 'tenant'; tenantId: string | null; organisation: string | null;
  refId: string; summary: Record<string, unknown>; createdAt: string; ageSeconds: number;
}

const iso = (v: unknown) => new Date(v as string).toISOString();

@Injectable()
export class OpsNoticesService {
  constructor(private readonly pool: AdminPool, private readonly audit: AdminAuditWriter) {}

  /** The OPEN notices, newest first. scope: 'platform' (tenant NULL), 'tenant', or 'all'. */
  async listOpen(q: { scope?: OpsNoticeScope; kind?: string; limit?: number } = {}): Promise<OpsNotice[]> {
    const params: unknown[] = [];
    const p = (v: unknown) => { params.push(v); return `$${params.length}`; };
    let where = 'n.acknowledged_at IS NULL';
    if (q.scope === 'platform') where += ' AND n.tenant_id IS NULL';
    else if (q.scope === 'tenant') where += ' AND n.tenant_id IS NOT NULL';
    if (q.kind) where += ` AND n.kind = ${p(q.kind)}`;
    const lim = p(Math.min(Math.max(q.limit ?? 100, 1), 200));
    const r = await this.pool.query(
      `SELECT n.id, n.kind, n.tenant_id, t.display_name AS org, n.ref_id, n.summary, n.created_at,
              floor(EXTRACT(EPOCH FROM (now() - n.created_at)))::bigint AS age_s
         FROM platform_ops_notices n LEFT JOIN tenants t ON t.id = n.tenant_id
        WHERE ${where} ORDER BY n.created_at DESC, n.id DESC LIMIT ${lim}`, params);
    return r.rows.map((x: any) => ({
      id: x.id, kind: x.kind, scope: x.tenant_id ? 'tenant' : 'platform', tenantId: x.tenant_id ?? null, organisation: x.org ?? null,
      refId: x.ref_id, summary: x.summary ?? {}, createdAt: iso(x.created_at), ageSeconds: Math.max(0, Number(x.age_s ?? 0)),
    }));
  }

  /** Close ONE notice of ANY kind. Audited; a second acknowledge is a 409, never a silent re-stamp. */
  async acknowledge(actor: AdminRequestContext, id: string, dto: { reason: string }) {
    const why = (dto?.reason ?? '').trim();
    if (why.length < 3 || why.length > 300) throw new BadRequestException('reason of 3–300 characters is required');
    return this.pool.withTx(async (c) => {
      const row = (await c.query(`SELECT id, kind, tenant_id, ref_id, acknowledged_at, acknowledged_by FROM platform_ops_notices WHERE id = $1 FOR UPDATE`, [id])).rows[0];
      if (!row) throw new NotFoundException({ code: 'OPS_NOTICE_NOT_FOUND', message: 'ops notice not found' });
      if (row.acknowledged_at) {
        throw new ConflictException({ code: 'OPS_NOTICE_ALREADY_ACKNOWLEDGED', message: `acknowledged at ${iso(row.acknowledged_at)}` });
      }
      const at = (await c.query(`UPDATE platform_ops_notices SET acknowledged_by = $2, acknowledged_at = now() WHERE id = $1 AND acknowledged_at IS NULL
                                 RETURNING acknowledged_at`, [id, actor.userId])).rows[0].acknowledged_at;
      await this.audit.write(c, {
        actorUserId: actor.userId, actorRole: actor.roles[0] ?? null, action: 'ops_notice.acknowledged', entityType: 'platform_ops_notice', entityId: id,
        oldValue: { acknowledged: false }, newValue: { acknowledged: true, kind: row.kind, scope: row.tenant_id ? 'tenant' : 'platform', tenantId: row.tenant_id ?? null, refId: row.ref_id },
        reason: why, ip: actor.ip, requestId: actor.requestId || null,
      });
      return { id, kind: row.kind as string, acknowledgedAt: iso(at) };
    });
  }
}
