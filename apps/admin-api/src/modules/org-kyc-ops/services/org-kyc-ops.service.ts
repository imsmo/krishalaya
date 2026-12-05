// apps/admin-api/src/modules/org-kyc-ops/services/org-kyc-ops.service.ts · PC-56 KYC-1c (founder D-10) · the platform's organisation desk.
// One transaction per act: row lock → the state rules (domain/org-kyc-ops.state.ts) → the write → the audit row (same tx). Every reveal
// is ALSO a decision row (act `reveal`, via `platform`, the operator's reason) — the cooperative can see who opened its documents.
import { Injectable } from '@nestjs/common';
import { AdminPool } from '../../../core/database/admin-pool';
import { AdminAuditWriter } from '../../../core/audit/admin-audit.writer';
import { AdminRequestContext } from '../../../core/auth/admin-auth.guard';
import { AdminObjectStore } from '../../../core/media/admin-object-store';
import { assertSecondPerson } from '../../../core/approval/two-person-rule';
import {
  OrgKycAct, OrgKycDocNotFoundError, OrgKycReasonRefusedError, OrgKycRefusedError, approvedStatus, refusalFor,
} from '../domain/org-kyc-ops.state';
import { OrgKycDocRow, OrgKycOpsRepository } from '../repositories/org-kyc-ops.repository';
import { QueryOrgKycDto, RequestDecisionDto } from '../dto/org-kyc-ops.dto';

const audit = (actor: AdminRequestContext) => ({ actorUserId: actor.userId, actorRole: actor.roles[0] ?? null, ip: actor.ip, requestId: actor.requestId || null });

@Injectable()
export class OrgKycOpsService {
  constructor(
    private readonly pool: AdminPool, private readonly auditor: AdminAuditWriter,
    private readonly repo: OrgKycOpsRepository, private readonly store: AdminObjectStore,
  ) {}

  list(q: QueryOrgKycDto): Promise<OrgKycDocRow[]> { return this.repo.list(q); }

  async get(id: string) {
    const doc = await this.repo.get(id);
    if (!doc || doc.subjectKind !== 'organisation') throw new OrgKycDocNotFoundError(id);
    const [decisions, organisation] = await Promise.all([this.repo.decisions(id), this.repo.organisationStatus(doc.tenantId)]);
    return { document: doc, decisions, organisation };
  }

  /** Open the scan: a short signed link, a decision row and an audit row — or nothing at all. */
  reveal(actor: AdminRequestContext, id: string, reason: string): Promise<{ url: string; expiresInSec: number }> {
    return this.pool.withTx(async (client) => {
      const cur = await this.locked(client, id);
      this.refuse('reveal', cur, actor.userId, true);
      const key = await this.repo.scanKey(client, id, cur.tenantId);
      if (!key) throw new OrgKycRefusedError('reveal', 'NO_SCAN');
      // throws (fails closed) when storage is not configured — nothing recorded. PC-56 FOLLOW-2b: the lifetime reported is the URL's own.
      const { url, expiresSec } = await this.store.presignDownloadWithExpiry(key);
      await this.repo.insertDecision(client, { tenantId: cur.tenantId, documentId: id, act: 'reveal', fromStatus: cur.status, toStatus: cur.status,
        reasonCode: null, note: reason, adminId: actor.userId });
      await this.auditor.write(client, { ...audit(actor), action: 'org_kyc.reveal', entityType: 'kyc_document', entityId: id,
        oldValue: null, newValue: { tenantId: cur.tenantId, docType: cur.docTypeCode }, reason });
      return { url, expiresInSec: expiresSec };
    });
  }

  request(actor: AdminRequestContext, id: string, b: RequestDecisionDto) {
    return this.pool.withTx(async (client) => {
      const cur = await this.locked(client, id);
      this.refuse('request', cur, actor.userId, await this.repo.openedBy(client, id, actor.userId));
      const reasonCode = b.act === 'reject' ? b.reasonCode! : null;
      if (reasonCode) {
        const meta = await this.repo.reasonMeta(client, reasonCode);
        if (!meta) throw new OrgKycReasonRefusedError(reasonCode, 'unknown');
        if (!meta.acts.includes('reject')) throw new OrgKycReasonRefusedError(reasonCode, 'not_a_reject_ground');
        if (meta.needsNote && !b.note) throw new OrgKycReasonRefusedError(reasonCode, 'needs_note');
      }
      await this.repo.request(client, id, actor.userId, b.act, reasonCode, b.note ?? null);
      await this.auditor.write(client, { ...audit(actor), action: 'org_kyc.request', entityType: 'kyc_document', entityId: id,
        oldValue: { status: cur.status }, newValue: { requestedAct: b.act, reasonCode, tenantId: cur.tenantId }, reason: b.note ?? null });
      return this.repo.getForUpdate(client, id);
    });
  }

  approve(actor: AdminRequestContext, id: string, reason: string) {
    return this.pool.withTx(async (client) => {
      const cur = await this.locked(client, id);
      this.refuse('approve', cur, actor.userId, await this.repo.openedBy(client, id, actor.userId));
      assertSecondPerson('org_kyc.approve', cur.requestedBy, actor.userId, 'A different operator must approve an organisation document than the one who requested the decision.');
      const to = approvedStatus(cur.requestedAct!);
      await this.repo.approve(client, id, actor.userId, to, cur.requestReasonCode, cur.requestNote);
      await this.repo.insertDecision(client, { tenantId: cur.tenantId, documentId: id, act: to === 'verified' ? 'verify' : 'reject',
        fromStatus: cur.status, toStatus: to, reasonCode: cur.requestReasonCode, note: cur.requestNote, adminId: actor.userId });
      await this.auditor.write(client, { ...audit(actor), action: `org_kyc.approve_${cur.requestedAct}`, entityType: 'kyc_document', entityId: id,
        oldValue: { status: cur.status, requestedBy: cur.requestedBy }, newValue: { status: to, tenantId: cur.tenantId }, reason });
      return this.repo.getForUpdate(client, id);
    });
  }

  cancel(actor: AdminRequestContext, id: string, reason: string) {
    return this.pool.withTx(async (client) => {
      const cur = await this.locked(client, id);
      this.refuse('cancel', cur, actor.userId, false);
      await this.repo.cancel(client, id);
      await this.auditor.write(client, { ...audit(actor), action: 'org_kyc.cancel', entityType: 'kyc_document', entityId: id,
        oldValue: { requestedAct: cur.requestedAct }, newValue: { requestedAct: null }, reason });
      return this.repo.getForUpdate(client, id);
    });
  }

  private async locked(client: Parameters<Parameters<AdminPool['withTx']>[0]>[0], id: string): Promise<OrgKycDocRow> {
    const cur = await this.repo.getForUpdate(client, id);
    if (!cur) throw new OrgKycDocNotFoundError(id);
    return cur;
  }
  private refuse(act: OrgKycAct, cur: OrgKycDocRow, actor: string, opened: boolean): void {
    const r = refusalFor(act, cur, actor, opened);
    if (r) throw new OrgKycRefusedError(act, r);
  }
}
