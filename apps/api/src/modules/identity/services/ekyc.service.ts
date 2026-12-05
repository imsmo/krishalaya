// modules/identity/services/ekyc.service.ts · Aadhaar/PAN eKYC start + OTP verify (audited, tokenised).
//
// FLOW (the raw id NEVER leaves this method's argument → provider boundary):
//   start(docType, idNumber):
//     1. validate the raw id locally (format + checksum) — reject BEFORE any provider call (anti-abuse).
//     2. call provider.start(rawId) — the adapter is the LAST place the raw id exists; it returns an opaque ref.
//     3. persist an ekyc_session bound to (tenant,user) with ONLY masked id + last-4 + provider ref. Never the raw id.
//   verify(sessionId, otp):
//     1. re-resolve the session by id AND the calling user (anti-IDOR; 404 to anyone else).
//     2. call provider.verify(ref, otp). On success → write the VAULT REF + last-4 onto the user, create a verified
//        kyc_documents row (verify_method=ekyc:<provider>, NO PII in verify_payload), flip the role kyc_status, audit.
//        On failure → count the attempt; lock after the cap.
//
// Idempotency, UoW (tx), outbox-in-tx and the audit row are all honoured. Money is not involved.
//
// PC-56 KYC-1a · THE GATES, IN ORDER, EACH A REFUSAL BY NAME AND EACH BEFORE ANY PROVIDER CALL (brief E-1/E-3/E-7/E-10):
//   1. the founder's switch `kyc_ekyc` OFF → EKYC_NOT_OFFERED (switched_off); no vendor configured → EKYC_NOT_OFFERED (no_provider);
//   2. no current consent for `kyc_identity_verification` (latest decision a grant, read on the primary) → EKYC_CONSENT_REQUIRED;
//   3. the id fails its checksum → EKYC_INVALID_ID (not counted);
//   4. the per-person daily start limit (3 / IST day, a setting) → EKYC_DAILY_LIMIT — the start is COUNTED before the call;
//   5. a paid check without a price / cap, or over the cap → KYC_PRICE_UNSET / KYC_CAP_UNSET / KYC_BUDGET_EXHAUSTED.
//   The NAME the provider matches against is the platform's own record (users.full_name), never a client-typed one, and only an
//   explicit `nameMatch === true` verifies: false, undefined or no name on file files the document for the desk (fail closed).
//   verify() re-checks the switch, the provider and the consent (a consent withdrawn mid-session stops the second provider call).
import { Inject, Injectable } from '@nestjs/common';
import { UNIT_OF_WORK, UnitOfWork, TxContext } from '../../../core/database/unit-of-work';
import { OUTBOX_WRITER, OutboxWriter } from '../../../core/outbox/outbox.writer';
import { AuditWriter } from '../../../core/audit/audit.writer';
import { uuidv7 } from '../../../core/database/uuid.util';
import { EKYC_PROVIDER, EkycProvider } from '../gateway/ekyc-provider.port';
import { EkycSession, EkycDoc } from '../domain/ekyc-session.entity';
import { EkycSessionRepository } from '../repositories/ekyc-session.repository';
import { UserRepository } from '../repositories/user.repository';
import { KycDocumentRepository } from '../repositories/kyc-document.repository';
import { UserTenantRoleRepository } from '../repositories/user-tenant-role.repository';
import { KycDocument } from '../domain/kyc-document.entity';
import { FlagsService } from '../../../core/feature-flags/flags.service';
import { ConsentRepository } from '../repositories/consent.repository';
import { KYC_SPEND_GATE, KycSpendGate } from './kyc-spend.service';
import { checkForDocType } from '../domain/kyc-spend';
import { projectRoleKyc } from './kyc-role-projector';
import { isValidId, maskId, last4 } from '../domain/id-masking';
import {
  InvalidGovIdError, EkycSessionNotFoundError, EkycVerificationFailedError, EkycTooManyAttemptsError, UserNotFoundError,
  EkycNotOfferedError, EkycConsentRequiredError, KYC_CONSENT_PURPOSE,
} from '../domain/identity.errors';

/** The founder's switch for the provider path (0254, OFF). Separate from `kyc` (the desk), which the controller already requires. */
export const KYC_EKYC_FLAG = 'kyc_ekyc';

interface StartInput { docType: EkycDoc; idNumber: string }
interface VerifyInput { sessionId: string; otp: string }

@Injectable()
export class EkycService {
  constructor(
    @Inject(UNIT_OF_WORK) private readonly uow: UnitOfWork,
    @Inject(OUTBOX_WRITER) private readonly outbox: OutboxWriter,
    @Inject(EKYC_PROVIDER) private readonly provider: EkycProvider,
    private readonly audit: AuditWriter,
    private readonly sessions: EkycSessionRepository,
    private readonly users: UserRepository,
    private readonly kyc: KycDocumentRepository,
    private readonly utr: UserTenantRoleRepository,
    private readonly flags: FlagsService,
    private readonly consents: ConsentRepository,
    @Inject(KYC_SPEND_GATE) private readonly spend: KycSpendGate,
  ) {}

  /** Gate 1 · the switch, then the provider. Same answer on start and verify. */
  private async assertOffered(tenantId: string, userId: string): Promise<void> {
    if (!(await this.flags.isEnabled(KYC_EKYC_FLAG, { tenantId, userId }))) throw new EkycNotOfferedError('switched_off');
    if (!this.provider.offered) throw new EkycNotOfferedError('no_provider');
  }

  /** Gate 2 · the person's LATEST decision for the KYC purpose is a grant — its id, read on the primary inside a short tx. */
  private async currentConsentId(tx: TxContext, userId: string): Promise<string> {
    const latest = await this.consents.latestDecisionTx(tx, userId, KYC_CONSENT_PURPOSE);
    if (!latest || !latest.granted) throw new EkycConsentRequiredError();
    return latest.id;
  }

  /** Begin a verification. The raw id is validated, sent to the provider, then discarded — only masked + ref persist. */
  async start(tenantId: string, userId: string, dto: StartInput) {
    // (1) the switch and the provider — nothing is read, counted or sent while eKYC is not offered.
    await this.assertOffered(tenantId, userId);
    // (2) consent first, and the platform's own record of the name (E-7) — one short tx on the primary.
    const pre = await this.uow.run(tenantId, async (tx) => ({
      consentId: await this.currentConsentId(tx, userId),
      fullName: await this.users.fullNameTx(tx, userId),
    }), { userId });
    // (3) local validation — never call the provider on garbage; never log the raw id. A malformed id is not counted.
    if (!isValidId(dto.docType, dto.idNumber)) throw new InvalidGovIdError(dto.docType);
    // (4) the per-person daily start limit, then (5) the paid-check budget — each its own committed tx, BEFORE the call.
    await this.spend.reserveStart(tenantId, userId);
    await this.spend.reserveSpend(tenantId, checkForDocType(dto.docType), this.provider.paid);

    // (6) provider start (the raw id boundary). Outside the tx — it's a remote call; the breaker/timeout guard it.
    const started = await this.provider.start({ docType: dto.docType, idNumber: dto.idNumber, fullName: pre.fullName });
    const maskedId = maskId(dto.docType, dto.idNumber);
    const l4 = last4(dto.idNumber);

    // (3) persist the session (masked-only) bound to the user; one in-flight per (user,docType).
    const result = await this.uow.run(tenantId, async (tx) => {
      const existing = await this.sessions.findPending(tx, tenantId, userId, dto.docType);
      if (existing) existing.expire(), await this.sessions.update(tx, existing); // supersede any stale pending one

      const session = EkycSession.start({
        id: uuidv7(), tenantId, userId, docType: dto.docType, providerCode: this.provider.providerCode,
        providerRef: started.providerRef, maskedId, last4: l4, otpRequired: started.otpRequired, consentId: pre.consentId,
      });
      await this.sessions.insert(tx, session);
      await this.flush(tx, session.id, session.pullEvents(), tenantId);
      await this.audit.write(tx, { tenantId, actorUserId: userId, action: 'identity.ekyc.start', entityType: 'ekyc_session', entityId: session.id, oldValue: null, newValue: { docType: dto.docType, maskedId, otpRequired: started.otpRequired, provider: this.provider.providerCode, consentId: pre.consentId }, reason: null, ip: null });
      return { id: session.id, docType: dto.docType, maskedId, otpRequired: started.otpRequired };
    }, { userId });
    return result;
  }

  /** Submit the OTP for a session. On success the verified vault ref + last-4 land on the user + a KYC doc is written. */
  async verify(tenantId: string, userId: string, dto: VerifyInput) {
    // the switch, the provider and the consent again — a kill-switch or a withdrawn consent stops the second provider call too
    await this.assertOffered(tenantId, userId);
    // load + anti-IDOR guard (id + user) and attempt-cap check BEFORE the remote call
    const pre = await this.uow.run(tenantId, async (tx) => {
      await this.currentConsentId(tx, userId);
      const s = await this.sessions.getOwnedForUpdate(tx, tenantId, dto.sessionId, userId);
      if (!s || s.status !== 'pending') throw new EkycSessionNotFoundError(dto.sessionId);
      if (s.isExpired()) { s.expire(); await this.sessions.update(tx, s); throw new EkycSessionNotFoundError(dto.sessionId); }
      s.assertCanAttempt();
      return { providerRef: s.providerRef, docType: s.docType };
    }, { userId });

    // remote verify (single attempt — adapter does NOT auto-retry an OTP). Outside the tx.
    const out = await this.provider.verify({ providerRef: pre.providerRef, otp: dto.otp });

    // apply the outcome in one tx (re-load under lock to avoid a lost update)
    return this.uow.run(tenantId, async (tx) => {
      const s = await this.sessions.getOwnedForUpdate(tx, tenantId, dto.sessionId, userId);
      if (!s || s.status !== 'pending') throw new EkycSessionNotFoundError(dto.sessionId);

      if (!out.verified || !out.vaultRef) {
        s.recordFailure(out.failureReason ?? 'verification_failed');
        await this.sessions.update(tx, s);
        await this.audit.write(tx, { tenantId, actorUserId: userId, action: 'identity.ekyc.verify_failed', entityType: 'ekyc_session', entityId: s.id, oldValue: null, newValue: { reason: out.failureReason ?? 'verification_failed', attempts: s.toProps().attempts }, reason: null, ip: null });
        await this.flush(tx, s.id, s.pullEvents(), tenantId);
        if (s.toProps().status === 'failed') throw new EkycTooManyAttemptsError();
        throw new EkycVerificationFailedError(out.failureReason ?? 'verification failed');
      }

      // SUCCESS — persist ONLY the opaque vault ref + last-4 (the raw id was never stored).
      s.markVerified({ nameMatch: out.nameMatch ?? null, validUntil: out.validUntil ?? null });
      await this.sessions.update(tx, s);

      const user = await this.users.getForUpdate(tx, userId);
      if (!user) throw new UserNotFoundError(userId);
      const props = s.toProps();
      if (props.docType === 'aadhaar') await this.users.setVaultRef(tx, userId, { aadhaarVaultRef: out.vaultRef, aadhaarLast4: props.last4 });
      else await this.users.setVaultRef(tx, userId, { panVaultRef: out.vaultRef });

      // [PC-56 TENANT-9a] F-1: a provider attestation verifies ONLY the roles its document type evidences (0180's
      // `kyc_doc_type_roles` — Aadhaar evidences the identity-only capacities, never a seller's), through the one writer of
      // role status (`projectRoleKyc`). No human reviewed it, so `reviewed_by` stays NULL (before 0180 the subject was
      // recorded as their own reviewer). And a NAME MISMATCH no longer verifies anything: the document is filed `pending`
      // for the desk, which decides it with the evidence in front of it.
      const docTypeId = await this.kyc.resolveDocTypeId(tx, tenantId, props.docType);
      let roleWrites: unknown[] = [];
      if (docTypeId) {
        // E-7 · FAIL CLOSED: only an explicit match verifies. false, undefined (the provider could not say) or no name on file →
        // the document is filed `pending` for the desk, which decides it with the evidence in front of it.
        const nameMismatch = out.nameMatch !== true;
        const open = nameMismatch ? await this.kyc.openSubmission(tx, tenantId, 'user', userId, props.docType) : null;
        if (!open) {
          const doc = KycDocument.submit({ id: uuidv7(), tenantId, userId, docTypeId, docTypeCode: props.docType, mediaId: null, docNoMasked: props.maskedId, verifyMethod: `ekyc:${this.provider.providerCode}`, validUntil: props.validUntil, submittedBy: userId });
          if (!nameMismatch) doc.verify(null);
          await this.kyc.insert(tx, doc);
          await this.kyc.insertDecision(tx, nameMismatch
            ? { tenantId, documentId: doc.id, act: 'submit', fromStatus: null, toStatus: 'pending', decidedBy: userId, via: 'submitter', note: 'eKYC name not confirmed as a match — filed for the desk' }
            : { tenantId, documentId: doc.id, act: 'verify', fromStatus: null, toStatus: 'verified', decidedBy: null, via: 'ekyc' });
          await this.flush(tx, doc.id, doc.pullEvents(), tenantId);
        }
        roleWrites = await projectRoleKyc(tx, tenantId, userId, this.kyc, this.utr);
      }

      await this.audit.write(tx, { tenantId, actorUserId: userId, action: 'identity.ekyc.verified', entityType: 'ekyc_session', entityId: s.id, oldValue: null, newValue: { docType: props.docType, maskedId: props.maskedId, nameMatch: out.nameMatch ?? null, provider: this.provider.providerCode, roleWrites }, reason: null, ip: null });
      await this.flush(tx, s.id, s.pullEvents(), tenantId);
      return { id: s.id, status: 'verified' as const, docType: props.docType, maskedId: props.maskedId, nameMatch: out.nameMatch ?? null };
    }, { userId });
  }

  /** Owner's recent eKYC sessions (masked-only). Keyset pagination. */
  async list(tenantId: string, userId: string, opts: { cursor?: { c: string; id: string }; limit: number }) {
    const rows = await this.sessions.listForUser(tenantId, userId, opts);
    return rows.map((s) => {
      const p = s.toProps();
      return { id: p.id, docType: p.docType, maskedId: p.maskedId, status: p.status, nameMatch: p.nameMatch, createdAt: undefined };
    });
  }

  private async flush(tx: TxContext, id: string, events: { type: string; payload: Record<string, unknown> }[], tenantId: string) {
    for (const e of events) await this.outbox.write(tx, { tenantId, aggregateType: 'ekyc_session', aggregateId: id, eventType: e.type, payload: { v: 1, ...e.payload } });
  }
}
