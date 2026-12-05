// modules/identity/domain/ekyc-session.entity.ts
// The aggregate that binds an external identity-vendor transaction to a (tenant,user) so its result is applied anti-IDOR.
// It NEVER holds a raw Aadhaar/PAN/GSTIN — only the vendor's session ref, a masked id + last-4 (once the server's own fetch returned
// them), the hash of the redirect nonce and the state.
//
// PC-56 KYC-1b (E-1): the DigiLocker shape — created → redirected → callback_received → verified | failed | expired (see the .state file).
// Every status change goes through `assertEkycTransition`.
import { EkycSessionStatus, EKYC_MAX_ATTEMPTS, assertEkycTransition, isOpenEkyc } from './ekyc-session.state';
import { EkycTooManyAttemptsError } from './identity.errors';
import type { DomainEvent } from './user.entity';

export type EkycDoc = 'aadhaar' | 'pan' | 'gstin';
export type EkycFlow = 'otp' | 'digilocker' | 'sync';

export interface EkycSessionProps {
  id: string;
  tenantId: string;
  userId: string;
  docType: EkycDoc;
  flow: EkycFlow;
  providerCode: string;
  providerRef: string;
  /** PC-56 KYC-1a (E-3): the consents row this start was made under (0254 requires one on every new session). */
  consentId: string | null;
  /** PC-56 KYC-1b: sha256 (hex) of the redirect nonce — the nonce itself is never stored. */
  stateHash: string | null;
  maskedId: string | null;
  last4: string | null;
  nameMatch: boolean | null;
  otpRequired: boolean;
  attempts: number;
  status: EkycSessionStatus;
  failureReason: string | null;
  validUntil: string | null;
  expiresAt: Date;
  verifiedAt: Date | null;
  costPaise: number | null;
  version: number;
}

/** Default session validity window (start → must complete within). DigiLocker's consent screen is a few minutes; 15 is generous. */
export const EKYC_SESSION_TTL_MS = 15 * 60 * 1000;

export class EkycSession {
  private readonly events: DomainEvent[] = [];
  private constructor(private props: EkycSessionProps) {}

  /** A new vendor check, born `created`. `stateHash` for a DigiLocker redirect; null for a synchronous check. */
  static create(input: {
    id: string; tenantId: string; userId: string; docType: EkycDoc; flow: Exclude<EkycFlow, 'otp'>; providerCode: string;
    providerRef: string; consentId: string; stateHash: string | null; maskedId?: string | null; last4?: string | null;
    costPaise?: number | null; now?: Date;
  }): EkycSession {
    const now = input.now ?? new Date();
    const s = new EkycSession({
      id: input.id, tenantId: input.tenantId, userId: input.userId, docType: input.docType, flow: input.flow,
      providerCode: input.providerCode, providerRef: input.providerRef, consentId: input.consentId, stateHash: input.stateHash,
      maskedId: input.maskedId ?? null, last4: input.last4 ?? null, nameMatch: null, otpRequired: false, attempts: 0, status: 'created',
      failureReason: null, validUntil: null, expiresAt: new Date(now.getTime() + EKYC_SESSION_TTL_MS), verifiedAt: null,
      costPaise: input.costPaise ?? null, version: 0,
    });
    s.events.push({ type: 'identity.ekyc_started', payload: { sessionId: s.props.id, userId: s.props.userId, tenantId: s.props.tenantId, docType: s.props.docType, flow: s.props.flow } });
    return s;
  }
  static rehydrate(props: EkycSessionProps): EkycSession { return new EkycSession(props); }

  get id() { return this.props.id; }
  get status() { return this.props.status; }
  get userId() { return this.props.userId; }
  get providerRef() { return this.props.providerRef; }
  get docType() { return this.props.docType; }
  get flow() { return this.props.flow; }
  get version() { return this.props.version; }
  toProps(): Readonly<EkycSessionProps> { return Object.freeze({ ...this.props }); }
  pullEvents(): DomainEvent[] { const e = [...this.events]; this.events.length = 0; return e; }

  isOpen(): boolean { return isOpenEkyc(this.props.status) || this.props.status === 'pending'; }
  isExpired(now: Date = new Date()): boolean { return this.isOpen() && now >= this.props.expiresAt; }

  /** The vendor gave the person somewhere to go (DigiLocker's consent screen). */
  markRedirected(): void { assertEkycTransition(this.props.status, 'redirected'); this.props.status = 'redirected'; }

  /** The vendor's callback arrived (signature already checked by its adapter). A HINT: nothing is verified by this. Idempotent. */
  markCallbackReceived(): boolean {
    if (this.props.status === 'callback_received') return false;
    assertEkycTransition(this.props.status, 'callback_received');
    this.props.status = 'callback_received';
    return true;
  }

  /** The SERVER'S OWN fetch said verified. Stamps only what D-6 allows: last-4, the masked display, the name verdict, the validity. */
  markVerified(input: { nameMatch?: boolean | null; validUntil?: string | null; last4?: string | null; maskedId?: string | null; now?: Date }): void {
    assertEkycTransition(this.props.status, 'verified');
    const now = input.now ?? new Date();
    this.props.status = 'verified';
    this.props.nameMatch = input.nameMatch ?? null;
    this.props.validUntil = input.validUntil ?? null;
    if (input.last4 !== undefined) this.props.last4 = input.last4;
    if (input.maskedId !== undefined) this.props.maskedId = input.maskedId;
    this.props.verifiedAt = now;
    this.props.failureReason = null;
    this.events.push({ type: 'identity.ekyc_verified', payload: { sessionId: this.props.id, userId: this.props.userId, tenantId: this.props.tenantId, docType: this.props.docType } });
  }

  /** The vendor (or the server's fetch) said no — terminal. The reason never carries an id or a name. */
  markFailed(reason: string): void {
    assertEkycTransition(this.props.status, 'failed');
    this.props.status = 'failed';
    this.props.failureReason = reason.slice(0, 60);
    this.events.push({ type: 'identity.ekyc_failed', payload: { sessionId: this.props.id, userId: this.props.userId, tenantId: this.props.tenantId, reason: this.props.failureReason } });
  }

  /** Legacy OTP rows: a failed attempt counts; at the cap the session locks (→ failed). */
  recordFailure(reason: string): void {
    this.props.attempts += 1;
    this.props.failureReason = reason;
    if (this.props.attempts >= EKYC_MAX_ATTEMPTS) {
      assertEkycTransition(this.props.status, 'failed');
      this.props.status = 'failed';
      this.events.push({ type: 'identity.ekyc_failed', payload: { sessionId: this.props.id, userId: this.props.userId, tenantId: this.props.tenantId, reason: 'attempts_exceeded' } });
    }
  }

  isLocked(): boolean { return this.props.attempts >= EKYC_MAX_ATTEMPTS || !this.isOpen(); }
  assertCanAttempt(): void { if (this.isLocked()) throw new EkycTooManyAttemptsError(); }

  expire(): void { assertEkycTransition(this.props.status, 'expired'); this.props.status = 'expired'; this.props.failureReason = 'expired'; }
}
