// modules/communication/services/tenant-sender.service.ts · PC-56 NOTIFY-1c (founder D-12, N1-B17) · THE TENANT'S OWN SENDER (tenant half).
//
// A tenant administrator (`tenant.settings`) registers ONE live sender per channel:
//   • EMAIL — its own domain. The row is written `pending` (audited, outbox), THEN SES `CreateEmailIdentity` is called OUTSIDE the
//     transaction (Law 12, `notify-ses-identity` policy) and its facts — the three DKIM CNAME tokens the tenant publishes — are recorded in
//     a second short transaction. "Check now" asks `GetEmailIdentity`; DKIM SUCCESS moves it to `verified` through the state machine.
//   • SMS — its own DLT header (the tenant's own DLT entity's paperwork). It is recorded `pending` and stays there until TWO platform
//     operators verify it in the admin realm (Law 11 — never here; the database refuses it from this role).
// The dispatch job uses a verified sender only while `tenant_own_sender` is ON for the tenant (NotificationService.prepareDispatch).
// The whole surface sits behind that flag (TenantSendersController), so with the flag OFF nothing here is reachable.
import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { UNIT_OF_WORK, UnitOfWork } from '../../../core/database/unit-of-work';
import { OUTBOX_WRITER, OutboxWriter } from '../../../core/outbox/outbox.writer';
import { AUDIT_WRITER, AuditWriter } from '../../../core/audit/audit.writer';
import { IDEMPOTENCY_SERVICE, IdempotencyService } from '../../../core/idempotency/idempotency.service';
import { CommEventType } from '../domain/communication.events';
import { SenderActRefusedError, SenderFormRefusedError, SenderNotFoundError } from '../domain/communication.errors';
import {
  SenderChannel, SenderStatus, canMoveSender, normaliseLocalPart, normaliseSenderDomain, normaliseSmsHeader, statusFromDkim,
} from '../domain/tenant-sender.state';
import { TenantSenderRepository, TenantSenderRow } from '../repositories/tenant-sender.repository';
import { IdentityFacts, SES_IDENTITY_CLIENT, SesIdentityPort } from '../gateway/ses-identity.client';
import { omit } from '../../../shared/utils/omit';

export interface RegisterSenderInput { channel: SenderChannel; displayName: string; fromDomain?: string; fromLocalPart?: string; smsHeader?: string }
interface Act { userId: string; idemKey?: string | null; ip?: string | null }

export interface SenderView extends Omit<TenantSenderRow, 'createdBy'> {
  /** The From an email from this sender would carry once verified (null for SMS). */
  fromAddress: string | null;
  /** The DNS records the tenant must publish for Easy DKIM (name → value), from SES's tokens. */
  dnsRecords: Array<{ type: 'CNAME'; name: string; value: string }>;
}

export function senderView(r: TenantSenderRow): SenderView {
  const rest = omit(r, 'createdBy');
  return {
    ...rest,
    fromAddress: r.channel === 'email' && r.fromDomain && r.fromLocalPart ? `${r.fromLocalPart}@${r.fromDomain}` : null,
    dnsRecords: r.channel === 'email' && r.fromDomain
      ? r.dkimTokens.map((tok) => ({ type: 'CNAME' as const, name: `${tok}._domainkey.${r.fromDomain}`, value: `${tok}.dkim.amazonses.com` })) : [],
  };
}

/** The registration form's refusals, computed from what was typed (pure). */
export function reviewSenderForm(i: RegisterSenderInput): { refusals: Array<{ field: string | null; code: string }>; normalised: { fromDomain: string | null; fromLocalPart: string | null; smsHeader: string | null; displayName: string } } {
  const refusals: Array<{ field: string | null; code: string }> = [];
  const displayName = String(i.displayName ?? '').replace(/[\r\n"<>]/g, ' ').trim();
  if (displayName.length < 2 || displayName.length > 120) refusals.push({ field: 'displayName', code: 'DISPLAY_NAME_LENGTH' });
  let fromDomain: string | null = null; let fromLocalPart: string | null = null; let smsHeader: string | null = null;
  if (i.channel === 'email') {
    fromDomain = normaliseSenderDomain(i.fromDomain ?? '');
    if (!fromDomain) refusals.push({ field: 'fromDomain', code: 'DOMAIN_INVALID' });
    fromLocalPart = normaliseLocalPart(i.fromLocalPart);
    if (!fromLocalPart) refusals.push({ field: 'fromLocalPart', code: 'LOCAL_PART_INVALID' });
    if (i.smsHeader) refusals.push({ field: 'smsHeader', code: 'NOT_FOR_CHANNEL' });
  } else if (i.channel === 'sms') {
    smsHeader = normaliseSmsHeader(i.smsHeader ?? '');
    if (!smsHeader) refusals.push({ field: 'smsHeader', code: 'HEADER_INVALID' });
    if (i.fromDomain) refusals.push({ field: 'fromDomain', code: 'NOT_FOR_CHANNEL' });
  } else {
    refusals.push({ field: 'channel', code: 'CHANNEL_UNKNOWN' });
  }
  return { refusals, normalised: { fromDomain, fromLocalPart, smsHeader, displayName } };
}

@Injectable()
export class TenantSenderService {
  private readonly log = new Logger('TenantSenderService');
  constructor(
    @Inject(UNIT_OF_WORK) private readonly uow: UnitOfWork,
    @Inject(OUTBOX_WRITER) private readonly outbox: OutboxWriter,
    @Inject(AUDIT_WRITER) private readonly audit: AuditWriter,
    @Inject(IDEMPOTENCY_SERVICE) private readonly idem: IdempotencyService,
    private readonly repo: TenantSenderRepository,
    @Optional() @Inject(SES_IDENTITY_CLIENT) private readonly ses?: SesIdentityPort | null,
  ) {}

  async list(tenantId: string): Promise<{ senders: SenderView[]; emailVerificationAvailable: boolean }> {
    const rows = await this.uow.run(tenantId, (tx) => this.repo.listForTenant(tx, tenantId));
    return { senders: rows.map(senderView), emailVerificationAvailable: !!this.ses };
  }

  async register(tenantId: string, input: RegisterSenderInput, act: Act): Promise<SenderView> {
    const run = async () => {
      const { refusals, normalised } = reviewSenderForm(input);
      if (refusals.length > 0) throw new SenderFormRefusedError(refusals);
      const row = await this.uow.run(tenantId, async (tx) => {
        if (await this.repo.liveFor(tx, tenantId, input.channel)) throw new SenderFormRefusedError([{ field: 'channel', code: 'ALREADY_REGISTERED' }]);
        const r = await this.repo.insert(tx, { tenantId, channel: input.channel, ...normalised, createdBy: act.userId });
        await this.outbox.write(tx, { tenantId, aggregateType: 'tenant_messaging_sender', aggregateId: r.id, eventType: CommEventType.TenantSenderRegistered, payload: { v: 1, senderId: r.id, channel: r.channel } });
        await this.audit.write(tx, { tenantId, actorUserId: act.userId, action: 'communication.sender.register', entityType: 'tenant_messaging_sender', entityId: r.id,
          oldValue: null, newValue: { channel: r.channel, fromDomain: r.fromDomain, smsHeader: r.smsHeader, displayName: r.displayName, status: r.status }, ip: act.ip ?? null });
        return r;
      }, { userId: act.userId });
      if (row.channel !== 'email' || !this.ses) return senderView(row);
      // OUTSIDE the transaction: the provider call (Law 12). A failure leaves the row pending with no facts — "Check now" retries.
      let facts: IdentityFacts | null = null;
      try { facts = await this.ses.create(row.fromDomain!); }
      catch (e) { this.log.warn(`ses create identity deferred for sender ${row.id}: ${(e as Error)?.name ?? 'error'}`); }
      return senderView(facts ? await this.applyFacts(tenantId, row.id, facts, act) : row);
    };
    return act.idemKey ? this.idem.remember(act.idemKey, act.userId, 'communication.sender.register', run) : run();
  }

  /** "Check now" — ask SES for the email identity's DKIM status and move the sender as the facts say (state machine, actor `provider`). */
  async refresh(tenantId: string, id: string, act: Act): Promise<SenderView> {
    const row = await this.uow.run(tenantId, (tx) => this.repo.getForTenant(tx, tenantId, id));
    if (!row) throw new SenderNotFoundError(id);
    if (row.channel !== 'email') throw new SenderActRefusedError('refresh', 'SMS_VERIFIED_BY_OPERATOR');
    if (row.status === 'disabled') throw new SenderActRefusedError('refresh', 'DISABLED');
    if (!this.ses) throw new SenderActRefusedError('refresh', 'PROVIDER_UNAVAILABLE');
    let facts: IdentityFacts | null;
    try { facts = (await this.ses.get(row.fromDomain!)) ?? await this.ses.create(row.fromDomain!); }
    catch (e) { this.log.warn(`ses get identity deferred for sender ${row.id}: ${(e as Error)?.name ?? 'error'}`); throw new SenderActRefusedError('refresh', 'PROVIDER_UNAVAILABLE'); }
    return senderView(await this.applyFacts(tenantId, id, facts, act));
  }

  private async applyFacts(tenantId: string, id: string, facts: IdentityFacts, act: Act): Promise<TenantSenderRow> {
    return this.uow.run(tenantId, async (tx) => {
      const cur = await this.repo.getForTenant(tx, tenantId, id, true);
      if (!cur) throw new SenderNotFoundError(id);
      const implied = statusFromDkim(facts.dkimStatus, facts.verifiedForSending);
      const to: SenderStatus = implied && canMoveSender(cur.channel, cur.status, implied, 'provider') ? implied : cur.status;
      const next = await this.repo.recordProviderFacts(tx, tenantId, id, {
        status: to, identityStatus: facts.identityStatus, dkimStatus: facts.dkimStatus, dkimTokens: facts.dkimTokens.length ? facts.dkimTokens : cur.dkimTokens,
        failureReason: to === 'failed' ? `dkim_${String(facts.dkimStatus ?? 'unknown').toLowerCase()}`.slice(0, 60) : null,
        verifiedAt: to === 'verified' ? (cur.verifiedAt ?? new Date()) : (to === 'failed' || to === 'pending' ? null : cur.verifiedAt),
      });
      if (to !== cur.status) {
        await this.outbox.write(tx, { tenantId, aggregateType: 'tenant_messaging_sender', aggregateId: id, eventType: CommEventType.TenantSenderStatusChanged, payload: { v: 1, senderId: id, from: cur.status, to } });
        await this.audit.write(tx, { tenantId, actorUserId: act.userId, action: 'communication.sender.status', entityType: 'tenant_messaging_sender', entityId: id,
          oldValue: { status: cur.status }, newValue: { status: to, dkimStatus: facts.dkimStatus, by: 'provider' }, ip: act.ip ?? null });
      }
      return next;
    }, { userId: act.userId });
  }
}
