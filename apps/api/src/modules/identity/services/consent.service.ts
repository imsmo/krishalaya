// modules/identity/services/consent.service.ts · DPDP consent capture (append-only).
import { Inject, Injectable } from '@nestjs/common';
import { UNIT_OF_WORK, UnitOfWork, SqlExecutor, TxContext } from '../../../core/database/unit-of-work';
import { OUTBOX_WRITER, OutboxWriter } from '../../../core/outbox/outbox.writer';
import { uuidv7 } from '../../../core/database/uuid.util';
import { Consent } from '../domain/consent.entity';
import { ConsentRepository } from '../repositories/consent.repository';
import { GrantConsentDto } from '../dto/grant-consent.dto';
import { ConsentHelperNotRecordedError, namesHelperOnBehalf } from '../domain/identity.errors';

@Injectable()
export class ConsentService {
  constructor(
    @Inject(UNIT_OF_WORK) private readonly uow: UnitOfWork,
    @Inject(OUTBOX_WRITER) private readonly outbox: OutboxWriter,
    private readonly repo: ConsentRepository,
  ) {}
  async grant(tenantId: string, userId: string, dto: GrantConsentDto) {
    // PC-56 OPS-1c · Q8-A: an on-behalf purpose with a helper named is refused by name, before anything is read or written.
    if (namesHelperOnBehalf(dto)) throw new ConsentHelperNotRecordedError(dto.purposeCode);
    let version = 'v1';
    await this.uow.run(tenantId, async (tx) => {
      // ADMIN-5b: resolved INSIDE the transaction, on the primary. The previous code read it from the replica BEFORE
      // opening the tx, so a version published in between (or simply not yet replicated) stamped the consent with a
      // version the person never saw. See ConsentRepository.currentPublishedVersion for why both halves mattered.
      const current = await this.repo.currentPublishedVersion(tx, dto.purposeCode);
      // No published version means the purpose has no notice anybody could have read. The label falls back to 'v1' as
      // before so an existing caller is not broken, but the POINTER stays null — which is what makes the record honestly
      // say "the words this person agreed to were never recorded" instead of implying they were.
      version = current?.version ?? 'v1';
      const c = Consent.record({ id: uuidv7(), userId, purposeCode: dto.purposeCode, version, granted: dto.granted, channel: dto.channel, assistedBy: dto.assistedBy ?? null, consentPurposeVersionId: current?.id ?? null });
      await this.repo.record(tx, c);
      await this.outbox.write(tx, { tenantId, aggregateType: 'user', aggregateId: userId, eventType: 'identity.consent_changed', payload: { v: 1, userId, purposeCode: dto.purposeCode, granted: dto.granted, version } });
    }, { userId });
    return { ok: true, version };
  }
  /**
   * PC-56 NOTIFY-1c (founder D-11) · a consent decision taken through the signed one-click link in a promotional email (no session: the
   * signed token IS the person's act). Recorded on the CALLER's transaction — the unsubscribe writes the consent, the preference rows, the
   * audit row and the outbox event together — as an append-only row with channel `email_link` (0253). Not reachable from the public
   * consent DTO: a client can never claim this channel. Idempotent by its caller (it records only a CHANGE of the latest decision).
   */
  async recordFromEmailLinkTx(tx: TxContext, tenantId: string, userId: string, purposeCode: string, granted: boolean): Promise<{ version: string }> {
    const current = await this.repo.currentPublishedVersion(tx, purposeCode);
    const version = current?.version ?? 'v1';
    const c = Consent.record({ id: uuidv7(), userId, purposeCode, version, granted, channel: 'email_link', assistedBy: null, consentPurposeVersionId: current?.id ?? null });
    await this.repo.record(tx, c);
    await this.outbox.write(tx, { tenantId, aggregateType: 'user', aggregateId: userId, eventType: 'identity.consent_changed', payload: { v: 1, userId, purposeCode, granted, version } });
    return { version };
  }
  list(tenantId: string, userId: string) { return this.repo.latestByUser(tenantId, userId); }

  /** PC-56 STORE-4c · B3 — the batched form of `isGranted` for the notification fan-out (communication reads identity's record THROUGH this
   *  service, never the repository): of `userIds`, who holds a grant as their latest decision. `x` is the caller's transaction. */
  grantedFor(x: SqlExecutor, userIds: readonly string[], purposeCode: string): Promise<Set<string>> { return this.repo.grantedFor(x, userIds, purposeCode); }
  /** PC-56 STORE-4c · B3 — one person's latest decision for `purposeCode` is a grant (the preference matrix's consent half), read on the
   *  replica under the person's own tenant context. */
  async latestGranted(tenantId: string, userId: string, purposeCode: string): Promise<boolean> {
    const latest = await this.repo.latestForPurpose(tenantId, userId, purposeCode);
    return latest?.granted === true;
  }
  /** Is the user's LATEST decision for `purposeCode` a grant? Optionally require it was assisted by a specific
   *  user (on-behalf consent: the farmer granted it with this ambassador as assistedBy). DPDP authority check. */
  async isGranted(tenantId: string, userId: string, purposeCode: string, assistedBy?: string): Promise<boolean> {
    const latest = await this.repo.latestForPurpose(tenantId, userId, purposeCode);
    if (!latest || !latest.granted) return false;
    if (assistedBy && latest.assistedBy !== assistedBy) return false;
    return true;
  }
}
