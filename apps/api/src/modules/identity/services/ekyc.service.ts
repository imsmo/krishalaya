// modules/identity/services/ekyc.service.ts · PC-56 KYC-1b (E-1) · IDENTITY CHECKS THROUGH THE VENDOR-NEUTRAL PORT.
//
// AADHAAR = DIGILOCKER ONLY (founder D-6): no Aadhaar number and no Aadhaar OTP passes through Krishalaya.
//   start      → the gates (below) → provider.startIdentityCheck(subject, purpose, consent, state) → a session born `created`, moved to
//                `redirected`; the person goes to the vendor's consent screen. Only the sha256 of our one-use `state` nonce is stored.
//   callback   → UNAUTHENTICATED. The adapter checks the vendor's signature (its own scheme) and names a session — A HINT ONLY: the session
//                moves to `callback_received` and nothing is verified by it. The server then fetches the result itself.
//   complete   → the person's app asks the server to fetch (same `resolve` as the callback; whichever comes first wins, the other is a no-op).
//   resolve    → provider.fetchResult(sessionRef), server-to-server. ONLY this verifies: last-4 + a masked display + OUR name verdict are
//                stored; the name on record is compared and discarded (never stored, logged, audited, evented).
// PAN / GSTIN = synchronous checks (verifyPan / verifyGstin), recorded as `sync` sessions. The GSTIN check character is validated
//   locally first (GSTIN_CHECKSUM_INVALID, not counted, nothing sent).
// The old OTP route (`verify`) is RETIRED: EKYC_FLOW_RETIRED (410).
//
// THE GATES, IN ORDER, EACH A REFUSAL BY NAME AND EACH BEFORE ANY PROVIDER CALL (KYC-1a, kept):
//   1. switch `kyc_ekyc` OFF → EKYC_NOT_OFFERED (switched_off); provider not offered → EKYC_NOT_OFFERED (no_provider | awaiting_contract);
//   2. no current consent for `kyc_identity_verification` → EKYC_CONSENT_REQUIRED;
//   3. a malformed id (PAN / GSTIN) → EKYC_INVALID_ID / GSTIN_CHECKSUM_INVALID (not counted);
//   4. the per-person daily start limit → EKYC_DAILY_LIMIT (counted before the call);
//   5. a paid check without a price / cap, or over the cap → KYC_PRICE_UNSET / KYC_CAP_UNSET / KYC_BUDGET_EXHAUSTED.
// THE NAME (founder D-13): OUR normalised token-set rule (`kyc.bank_name_match_rule`, money_path) on users.full_name vs the vendor's
//   name on record. The vendor's own boolean is recorded nowhere and never decides. No name on file / none on record → not a match →
//   the document is filed `pending` for the desk (fail closed, as 1a).
import { Inject, Injectable } from '@nestjs/common';
import { createHash, randomBytes } from 'crypto';
import { UNIT_OF_WORK, UnitOfWork, TxContext } from '../../../core/database/unit-of-work';
import { OUTBOX_WRITER, OutboxWriter } from '../../../core/outbox/outbox.writer';
import { AuditWriter } from '../../../core/audit/audit.writer';
import { uuidv7 } from '../../../core/database/uuid.util';
import { EKYC_PROVIDER, EkycProvider, IdentityResult } from '../gateway/ekyc-provider.port';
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
import { isValidPan, maskPan } from '../domain/id-masking';
import { GSTIN_SHAPE, isValidGstin, maskGstin, normaliseGstin } from '../domain/gstin';
import { decideNameMatch, nameMatchRuleOf } from '../domain/name-match';
import {
  InvalidGovIdError, EkycSessionNotFoundError, EkycNotOfferedError, EkycConsentRequiredError, KYC_CONSENT_PURPOSE,
  EkycFlowRetiredError, IdentityCallbackRefusedError, GstinChecksumError,
} from '../domain/identity.errors';

/** The founder's switch for the provider path (0254, OFF). Separate from `kyc` (the desk), which the controller already requires. */
export const KYC_EKYC_FLAG = 'kyc_ekyc';
/** The one name rule setting (D-13) — shared by the bank check and the identity checks. */
export const NAME_MATCH_RULE_SETTING = 'kyc.bank_name_match_rule';

/** The kyc_documents doc-type code each check files (0180 vocabulary: a GSTIN files as `gst_cert`). */
const KYC_DOC_CODE: Record<EkycDoc, string> = { aadhaar: 'aadhaar', pan: 'pan', gstin: 'gst_cert' };

export interface EkycView { id: string; docType: EkycDoc; status: string; maskedId: string | null; nameMatch: boolean | null; failureReason?: string | null }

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

  /** Gate 1 · the switch, then the provider. */
  private async assertOffered(tenantId: string, userId: string): Promise<void> {
    if (!(await this.flags.isEnabled(KYC_EKYC_FLAG, { tenantId, userId }))) throw new EkycNotOfferedError('switched_off');
    if (!this.provider.offered) throw new EkycNotOfferedError(this.provider.notOfferedReason ?? 'no_provider');
  }

  /** Gate 2 · the person's LATEST decision for the KYC purpose is a grant — its id, read on the primary. */
  private async currentConsentId(tx: TxContext, userId: string): Promise<string> {
    const latest = await this.consents.latestDecisionTx(tx, userId, KYC_CONSENT_PURPOSE);
    if (!latest || !latest.granted) throw new EkycConsentRequiredError();
    return latest.id;
  }

  private preflight(tenantId: string, userId: string) {
    return this.uow.run(tenantId, async (tx) => ({
      consentId: await this.currentConsentId(tx, userId),
      fullName: await this.users.fullNameTx(tx, userId),
    }), { userId });
  }

  // ───────────────────────────────────────── Aadhaar through DigiLocker ─────────────────────────────────────────

  /** Begin a DigiLocker check: returns where to send the person. No Aadhaar number is asked for. */
  async start(tenantId: string, userId: string, dto: { docType: 'aadhaar' }): Promise<EkycView & { redirectUrl: string }> {
    if (dto.docType !== 'aadhaar') throw new EkycFlowRetiredError();   // the DTO allows only aadhaar; PAN / GSTIN have their own calls
    await this.assertOffered(tenantId, userId);
    const pre = await this.preflight(tenantId, userId);
    await this.spend.reserveStart(tenantId, userId);
    await this.spend.reserveSpend(tenantId, checkForDocType('aadhaar'), this.provider.paid);

    const id = uuidv7();
    const nonce = randomBytes(24).toString('base64url');
    const stateHash = createHash('sha256').update(nonce).digest('hex');
    // the vendor sees OUR opaque session id and the platform's own record of the name — never a typed one
    const started = await this.provider.startIdentityCheck({
      subject: { reference: id, fullName: pre.fullName }, purpose: 'aadhaar_digilocker', consentId: pre.consentId, state: nonce,
    });

    return this.uow.run(tenantId, async (tx) => {
      const existing = await this.sessions.findOpen(tx, tenantId, userId, 'aadhaar');
      if (existing) { existing.expire(); await this.sessions.update(tx, existing); }   // one in flight per person
      const s = EkycSession.create({
        id, tenantId, userId, docType: 'aadhaar', flow: 'digilocker', providerCode: this.provider.providerCode,
        providerRef: started.sessionRef, consentId: pre.consentId, stateHash,
      });
      await this.sessions.insert(tx, s);
      const fresh = (await this.sessions.getForUpdate(tx, tenantId, id))!;
      fresh.markRedirected();
      await this.sessions.update(tx, fresh);
      await this.audit.write(tx, { tenantId, actorUserId: userId, action: 'identity.ekyc.start', entityType: 'ekyc_session', entityId: id, oldValue: null, newValue: { docType: 'aadhaar', flow: 'digilocker', provider: this.provider.providerCode, consentId: pre.consentId }, reason: null, ip: null });
      await this.flush(tx, id, s.pullEvents(), tenantId);
      return { id, docType: 'aadhaar' as const, status: 'redirected', maskedId: null, nameMatch: null, redirectUrl: started.redirectUrl };
    }, { userId });
  }

  /** The vendor's callback (UNAUTHENTICATED). A hint: signature checked, session found, marked — then the SERVER fetches the result. */
  async callback(providerCode: string, rawBody: string, headers: Record<string, string | undefined>): Promise<{ ok: true; status: string }> {
    if (!this.provider.offered || providerCode !== this.provider.providerCode) throw new IdentityCallbackRefusedError('unknown_session');
    const verdict = this.provider.verifyCallback({ rawBody, headers });
    if (!verdict.ok) throw new IdentityCallbackRefusedError(verdict.reason);
    // the ONE cross-tenant question (0255 definer): whose session is this vendor ref?
    const ctx = await this.uow.run('', (tx) => this.sessions.contextForProviderRef(tx, this.provider.providerCode, verdict.hint.sessionRef));
    if (!ctx) throw new IdentityCallbackRefusedError('unknown_session');

    const marked = await this.uow.run(ctx.tenantId, async (tx) => {
      const s = await this.sessions.getForUpdate(tx, ctx.tenantId, ctx.sessionId);
      if (!s) return null;
      if (s.status === 'redirected' && s.markCallbackReceived()) await this.sessions.update(tx, s);
      return { userId: s.userId, status: s.status };
    });
    if (!marked) throw new IdentityCallbackRefusedError('unknown_session');
    // the switch is still the founder's: OFF → the hint is recorded, nothing is fetched
    if (!(await this.flags.isEnabled(KYC_EKYC_FLAG, { tenantId: ctx.tenantId, userId: marked.userId }))) return { ok: true, status: marked.status };
    try {
      const v = await this.resolve(ctx.tenantId, ctx.sessionId, null);
      return { ok: true, status: v.status };
    } catch {
      // a vendor that is down degrades to "the person's app asks again" (complete) — the hint is kept, never trusted
      return { ok: true, status: marked.status };
    }
  }

  /** The person's app asks the server to fetch the result (after the redirect back). */
  async complete(tenantId: string, userId: string, sessionId: string): Promise<EkycView> {
    await this.assertOffered(tenantId, userId);
    return this.resolve(tenantId, sessionId, userId);
  }

  /** THE ONLY PATH THAT VERIFIES: the server's own fetch. `ownerId` null = the callback path (tenant from the definer). */
  private async resolve(tenantId: string, sessionId: string, ownerId: string | null): Promise<EkycView> {
    const load = (tx: TxContext) => ownerId
      ? this.sessions.getOwnedForUpdate(tx, tenantId, sessionId, ownerId)
      : this.sessions.getForUpdate(tx, tenantId, sessionId);

    const pre = await this.uow.run(tenantId, async (tx) => {
      const s = await load(tx);
      if (!s || s.flow !== 'digilocker') throw new EkycSessionNotFoundError(sessionId);
      if (!s.isOpen()) return { done: this.view(s) } as const;
      if (s.isExpired()) { s.expire(); await this.sessions.update(tx, s); return { done: this.view(s) } as const; }
      await this.currentConsentId(tx, s.userId);   // a consent withdrawn mid-session stops the fetch
      return { ref: s.providerRef, userId: s.userId } as const;
    }, ownerId ? { userId: ownerId } : undefined);
    if ('done' in pre) return pre.done!;

    const result = await this.provider.fetchResult(pre.ref);

    return this.uow.run(tenantId, async (tx) => {
      const s = await load(tx);
      if (!s) throw new EkycSessionNotFoundError(sessionId);
      if (!s.isOpen()) return this.view(s);                          // the other path got there first
      if (result.status === 'pending') return this.view(s);
      return this.applyResult(tx, tenantId, s, result);
    }, { userId: pre.userId });
  }

  // ───────────────────────────────────────── PAN / GSTIN (synchronous) ─────────────────────────────────────────

  async verifyPan(tenantId: string, userId: string, dto: { pan: string }): Promise<EkycView> {
    await this.assertOffered(tenantId, userId);
    const pre = await this.preflight(tenantId, userId);
    const pan = (dto.pan ?? '').trim().toUpperCase();
    if (!isValidPan(pan)) throw new InvalidGovIdError('pan');
    await this.spend.reserveStart(tenantId, userId);
    await this.spend.reserveSpend(tenantId, 'pan', this.provider.paid);
    const result = await this.provider.verifyPan({ pan, fullName: pre.fullName });
    return this.recordSync(tenantId, userId, 'pan', pre.consentId, maskPan(pan), pan.slice(-4), result);
  }

  async verifyGstin(tenantId: string, userId: string, dto: { gstin: string }): Promise<EkycView> {
    await this.assertOffered(tenantId, userId);
    const pre = await this.preflight(tenantId, userId);
    const gstin = normaliseGstin(dto.gstin ?? '');
    if (!GSTIN_SHAPE.test(gstin)) throw new InvalidGovIdError('gstin');
    if (!isValidGstin(gstin)) throw new GstinChecksumError();          // local mod-36 check: nothing counted, nothing sent
    await this.spend.reserveStart(tenantId, userId);
    await this.spend.reserveSpend(tenantId, 'gstin', this.provider.paid);
    const result = await this.provider.verifyGstin({ gstin });
    return this.recordSync(tenantId, userId, 'gstin', pre.consentId, maskGstin(gstin), gstin.slice(-4), result);
  }

  private recordSync(tenantId: string, userId: string, docType: 'pan' | 'gstin', consentId: string, maskedId: string, l4: string, result: IdentityResult): Promise<EkycView> {
    return this.uow.run(tenantId, async (tx) => {
      const id = uuidv7();
      const s = EkycSession.create({
        id, tenantId, userId, docType, flow: 'sync', providerCode: this.provider.providerCode,
        providerRef: result.vendorRef ?? `sync:${id}`, consentId, stateHash: null, maskedId, last4: l4,
      });
      await this.sessions.insert(tx, s);
      await this.audit.write(tx, { tenantId, actorUserId: userId, action: 'identity.ekyc.start', entityType: 'ekyc_session', entityId: id, oldValue: null, newValue: { docType, flow: 'sync', maskedId, provider: this.provider.providerCode, consentId }, reason: null, ip: null });
      await this.flush(tx, id, s.pullEvents(), tenantId);
      const fresh = (await this.sessions.getForUpdate(tx, tenantId, id))!;
      if (result.status === 'pending') { fresh.markFailed('vendor_no_answer'); await this.sessions.update(tx, fresh); await this.flush(tx, id, fresh.pullEvents(), tenantId); return this.view(fresh); }
      return this.applyResult(tx, tenantId, fresh, result, { maskedId, last4: l4 });
    }, { userId });
  }

  // ───────────────────────────────────────── applying a server-fetched result ─────────────────────────────────────────

  private async applyResult(tx: TxContext, tenantId: string, s: EkycSession, r: IdentityResult, known?: { maskedId: string; last4: string }): Promise<EkycView> {
    const userId = s.userId;
    if (!r.verified) {
      s.markFailed(r.failureReason ?? 'vendor_failed');
      await this.sessions.update(tx, s);
      await this.audit.write(tx, { tenantId, actorUserId: userId, action: 'identity.ekyc.verify_failed', entityType: 'ekyc_session', entityId: s.id, oldValue: null, newValue: { docType: s.docType, reason: s.toProps().failureReason, provider: this.provider.providerCode }, reason: null, ip: null });
      await this.flush(tx, s.id, s.pullEvents(), tenantId);
      return this.view(s);
    }

    // OUR name rule (D-13) on the platform's record vs the vendor's — the vendor's own boolean never decides.
    const rule = nameMatchRuleOf(await this.sessions.setting(tx, NAME_MATCH_RULE_SETTING));
    const fullName = await this.users.fullNameTx(tx, userId);
    const nameMatch = decideNameMatch(fullName, r.nameOnRecord, rule).match;
    // r.nameOnRecord is not used past this line.

    const l4 = known?.last4 ?? r.last4;
    const maskedId = known?.maskedId ?? (l4 ? `XXXXXXXX${l4}` : null);
    s.markVerified({ nameMatch, validUntil: null, last4: l4 ?? null, maskedId });
    await this.sessions.update(tx, s);

    const props = s.toProps();
    if (props.docType === 'aadhaar') await this.users.setVaultRef(tx, userId, { aadhaarVaultRef: `${props.providerCode}:${props.providerRef}`, aadhaarLast4: l4 ?? null });
    else if (props.docType === 'pan') await this.users.setVaultRef(tx, userId, { panVaultRef: `${props.providerCode}:${props.providerRef}` });

    // a provider attestation verifies ONLY the roles its document evidences, through the one writer of role status (TENANT-9a F-1);
    // a name that is not OUR match files the document `pending` for the desk (fail closed).
    const code = KYC_DOC_CODE[props.docType];
    const docTypeId = await this.kyc.resolveDocTypeId(tx, tenantId, code);
    let roleWrites: unknown[] = [];
    if (docTypeId) {
      const nameMismatch = !nameMatch;
      const open = nameMismatch ? await this.kyc.openSubmission(tx, tenantId, 'user', userId, code) : null;
      if (!open) {
        const doc = KycDocument.submit({ id: uuidv7(), tenantId, userId, docTypeId, docTypeCode: code, mediaId: null, docNoMasked: maskedId, verifyMethod: `ekyc:${this.provider.providerCode}`, validUntil: null, submittedBy: userId });
        if (!nameMismatch) doc.verify(null);
        await this.kyc.insert(tx, doc);
        await this.kyc.insertDecision(tx, nameMismatch
          ? { tenantId, documentId: doc.id, act: 'submit', fromStatus: null, toStatus: 'pending', decidedBy: userId, via: 'submitter', note: 'eKYC name not confirmed as a match — filed for the desk' }
          : { tenantId, documentId: doc.id, act: 'verify', fromStatus: null, toStatus: 'verified', decidedBy: null, via: 'ekyc' });
        await this.flush(tx, doc.id, doc.pullEvents(), tenantId);
      }
      roleWrites = await projectRoleKyc(tx, tenantId, userId, this.kyc, this.utr);
    }
    await this.audit.write(tx, { tenantId, actorUserId: userId, action: 'identity.ekyc.verified', entityType: 'ekyc_session', entityId: s.id, oldValue: null, newValue: { docType: props.docType, flow: props.flow, maskedId, nameMatch, nameRule: rule, provider: this.provider.providerCode, roleWrites }, reason: null, ip: null });
    await this.flush(tx, s.id, s.pullEvents(), tenantId);
    return this.view(s);
  }

  /** RETIRED (D-6): no Aadhaar OTP passes through the app. */
  async verify(): Promise<never> { throw new EkycFlowRetiredError(); }

  /** Owner's recent eKYC sessions (masked-only). Keyset pagination. */
  async list(tenantId: string, userId: string, opts: { cursor?: { c: string; id: string }; limit: number }) {
    const rows = await this.sessions.listForUser(tenantId, userId, opts);
    return rows.map((s) => {
      const p = s.toProps();
      return { id: p.id, docType: p.docType, flow: p.flow, maskedId: p.maskedId, status: p.status, nameMatch: p.nameMatch };
    });
  }

  private view(s: EkycSession): EkycView {
    const p = s.toProps();
    return { id: p.id, docType: p.docType, status: p.status, maskedId: p.maskedId, nameMatch: p.nameMatch, failureReason: p.failureReason };
  }

  private async flush(tx: TxContext, id: string, events: { type: string; payload: Record<string, unknown> }[], tenantId: string) {
    for (const e of events) await this.outbox.write(tx, { tenantId, aggregateType: 'ekyc_session', aggregateId: id, eventType: e.type, payload: { v: 1, ...e.payload } });
  }
}
