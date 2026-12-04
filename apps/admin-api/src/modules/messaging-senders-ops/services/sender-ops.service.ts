// apps/admin-api/src/modules/messaging-senders-ops/services/sender-ops.service.ts · PC-56 NOTIFY-1c (founder D-12) · the operator's acts
// on a tenant's own sender: request-verify and approve an SMS header (two different people), and disable any sender (the kill-switch).
// One transaction per act: row lock → the state rules → the update → the audit row (same tx, §4).
import { Injectable } from '@nestjs/common';
import { AdminPool } from '../../../core/database/admin-pool';
import { AdminAuditWriter } from '../../../core/audit/admin-audit.writer';
import { AdminRequestContext } from '../../../core/auth/admin-auth.guard';
import { assertSecondPerson } from '../../../core/approval/two-person-rule';
import { OperatorAct, SenderOpsNotFoundError, SenderOpsRefusedError, nextStatus, refusalFor } from '../domain/sender-ops.state';
import { SenderOpsRepository, SenderOpsRow } from '../repositories/sender-ops.repository';
import { QuerySendersDto } from '../dto/sender-ops.dto';

@Injectable()
export class SenderOpsService {
  constructor(private readonly pool: AdminPool, private readonly audit: AdminAuditWriter, private readonly repo: SenderOpsRepository) {}

  list(q: QuerySendersDto): Promise<SenderOpsRow[]> { return this.repo.list(q); }

  requestVerify(actor: AdminRequestContext, id: string, reason: string) { return this.act(actor, 'request_verify', id, reason); }
  approve(actor: AdminRequestContext, id: string, reason: string) { return this.act(actor, 'approve', id, reason); }
  disable(actor: AdminRequestContext, id: string, reason: string) { return this.act(actor, 'disable', id, reason); }

  private act(actor: AdminRequestContext, act: OperatorAct, id: string, reason: string): Promise<SenderOpsRow> {
    return this.pool.withTx(async (client) => {
      const cur = await this.repo.getForUpdate(client, id);
      if (!cur) throw new SenderOpsNotFoundError(id);
      const refusal = refusalFor(act, cur);
      if (refusal) throw new SenderOpsRefusedError(act, refusal);
      if (act === 'approve') assertSecondPerson('tenant_sender.approve', cur.verifyRequestedBy, actor.userId, 'A different operator must approve an SMS header than the one who requested it.');
      const to = nextStatus(act, cur);
      const next = act === 'request_verify' ? await this.repo.requestVerify(client, id, actor.userId)
        : act === 'approve' ? await this.repo.approve(client, id, actor.userId)
          : await this.repo.disable(client, id, actor.userId, reason);
      await this.audit.write(client, {
        actorUserId: actor.userId, actorRole: actor.roles[0] ?? null, action: `tenant_sender.${act}`, entityType: 'tenant_messaging_sender', entityId: id,
        oldValue: { status: cur.status, tenantId: cur.tenantId, channel: cur.channel }, newValue: { status: to }, reason, ip: actor.ip, requestId: actor.requestId || null,
      });
      return next;
    });
  }
}
