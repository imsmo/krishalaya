// modules/communication/services/unsubscribe.service.ts · PC-56 NOTIFY-1c (founder D-11, N1-B14) · THE ONE-CLICK UNSUBSCRIBE.
//
// A promotional email's link (and its RFC 8058 `List-Unsubscribe` one-click POST) lands here WITHOUT a session: the signed token is the
// person's act. What it does is the DPDP thing, through the existing consent path (identity's ConsentService — never its repository):
//   • unsubscribe → the person's `marketing` consent is WITHDRAWN, recorded append-only with channel `email_link` (0253). The notification
//     fan-out already refuses every promotional notice to a person whose latest `marketing` decision is not a grant (`suppressed ·
//     no_consent`, STORE-4c D2), so the NEXT promotion is not sent — on any channel — while every transactional notice still goes;
//   • undo → the consent is GRANTED again (the person's own click on the landing page), same channel; their earlier per-channel opt-ins
//     were never touched, so undo restores exactly what was there.
// IDEMPOTENT AND REPLAY-SAFE: each act records a row only when it CHANGES the latest decision; the same link pressed twice (or a mail
// client's one-click POST followed by a person's click) records once and answers the same. The token's MAC is checked in constant time
// before anything is read (domain/unsubscribe-token.ts); a refused token changes nothing and reveals nothing about the person.
import { Inject, Injectable, Logger } from '@nestjs/common';
import { UNIT_OF_WORK, UnitOfWork } from '../../../core/database/unit-of-work';
import { OUTBOX_WRITER, OutboxWriter } from '../../../core/outbox/outbox.writer';
import { AUDIT_WRITER, AuditWriter } from '../../../core/audit/audit.writer';
import { METRICS, Metrics } from '../../../core/observability/metrics';
import { AppConfig } from '../../../core/config/app-config';
import { ConsentService } from '../../identity/services/consent.service';
import { CommEventType } from '../domain/communication.events';
import { UnsubscribeTokenRefusedError } from '../domain/communication.errors';
import { UnsubscribeClaims, verifyUnsubscribeToken } from '../domain/unsubscribe-token';
import { PROMOTIONAL_CONSENT_PURPOSE } from './notification.service';

export interface UnsubscribeView {
  category: 'promotional';
  /** true when the person's latest marketing decision is NOT a grant (no promotional notice will be sent). */
  unsubscribed: boolean;
  /** whether THIS call recorded a new decision (false on a replay). */
  changed: boolean;
  expiresAt: string;
}

@Injectable()
export class UnsubscribeService {
  private readonly log = new Logger('UnsubscribeService');
  constructor(
    @Inject(UNIT_OF_WORK) private readonly uow: UnitOfWork,
    @Inject(OUTBOX_WRITER) private readonly outbox: OutboxWriter,
    @Inject(AUDIT_WRITER) private readonly audit: AuditWriter,
    @Inject(METRICS) private readonly metrics: Metrics,
    private readonly config: AppConfig,
    private readonly consents: ConsentService,
  ) {}

  private claims(token: unknown, now = new Date()): UnsubscribeClaims {
    const v = verifyUnsubscribeToken(this.config.notifyLinks.secret, token, now);
    if (!v.ok) {
      this.metrics.inc('comm.unsubscribe_refused', { reason: v.reason });
      throw new UnsubscribeTokenRefusedError(v.reason);
    }
    return v.claims;
  }

  /** The landing page's GET: what the link would do, and the person's current state. Writes nothing. */
  async preview(token: unknown): Promise<UnsubscribeView> {
    const c = this.claims(token);
    const granted = await this.uow.run(c.tenantId ?? '', async (tx) => (await this.consents.grantedFor(tx, [c.userId], PROMOTIONAL_CONSENT_PURPOSE)).has(c.userId));
    return { category: c.category, unsubscribed: !granted, changed: false, expiresAt: c.expiresAt.toISOString() };
  }

  /** The act (POST; RFC 8058 one-click works without a cookie): withdraw the marketing consent, `email_link`. */
  async unsubscribe(token: unknown, ip: string | null): Promise<UnsubscribeView> { return this.decide(token, false, ip); }
  /** The landing page's Undo: grant it again (the person's own click). */
  async undo(token: unknown, ip: string | null): Promise<UnsubscribeView> { return this.decide(token, true, ip); }

  private async decide(token: unknown, grant: boolean, ip: string | null): Promise<UnsubscribeView> {
    const c = this.claims(token);
    const tenantId = c.tenantId ?? '';
    const changed = await this.uow.run(tenantId, async (tx) => {
      // serialise two clicks of the same person (a mail client's POST racing a person's click): one decision, recorded once
      await tx.query(`SELECT pg_advisory_xact_lock(hashtext('kv-unsubscribe:' || $1))`, [c.userId]);
      const granted = (await this.consents.grantedFor(tx, [c.userId], PROMOTIONAL_CONSENT_PURPOSE)).has(c.userId);
      if (granted === grant) return false;                                         // already so — a replay changes nothing
      const { version } = await this.consents.recordFromEmailLinkTx(tx, tenantId, c.userId, PROMOTIONAL_CONSENT_PURPOSE, grant);
      await this.outbox.write(tx, { tenantId: c.tenantId, aggregateType: 'user', aggregateId: c.userId,
        eventType: grant ? CommEventType.PromotionalResubscribed : CommEventType.PromotionalUnsubscribed, payload: { v: 1, userId: c.userId, category: c.category, source: 'email_link' } });
      await this.audit.write(tx, {
        tenantId: c.tenantId, actorUserId: c.userId, actorRole: 'email_link', action: grant ? 'communication.promotional.resubscribe' : 'communication.promotional.unsubscribe',
        entityType: 'consent', entityId: c.userId, oldValue: { purpose: PROMOTIONAL_CONSENT_PURPOSE, granted: !grant },
        newValue: { purpose: PROMOTIONAL_CONSENT_PURPOSE, granted: grant, channel: 'email_link', version }, reason: 'one-click link in a promotional email', ip,
      });
      return true;
    }, { userId: c.userId });
    this.metrics.inc(grant ? 'comm.resubscribed' : 'comm.unsubscribed', { changed: String(changed) });
    return { category: c.category, unsubscribed: !grant, changed, expiresAt: c.expiresAt.toISOString() };
  }
}
