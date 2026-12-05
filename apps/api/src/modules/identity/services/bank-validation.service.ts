// modules/identity/services/bank-validation.service.ts · PC-56 KYC-1b (E-3 / E-4, founder D-3 / D-13 / D-14) · THE ₹1 BANK-ACCOUNT CHECK.
//
//   request(account)  — after a bank account is tokenised (or asked again): the switch `kyc_bank_validation` (OFF ⇒ no call, the gate
//                       stays closed and says `switched_off`), our own idempotency key (one check per account per IST day — a repeat
//                       returns the stored one), the platform's spend (the ₹1 + fees is a platform cost: kyc.price_paise.bank_validation
//                       and the daily cap — NULL ⇒ refused kyc_price_unset, nothing sent), then RazorpayX FAV outside any transaction.
//   apply(result)     — the signed webhook (fund_account.validation.completed / .failed, verified on the EXISTING RazorpayX webhook path)
//                       or the poll fallback: our name rule against the person's KYC name (users.full_name, never a typed one), then the
//                       state machine — failed / invalid never verify; a completed + active check verifies ONLY when the rule passed;
//                       otherwise `name_mismatch`, for a second person. `penny_verified_at` is written only on a pass.
//   review(decision)  — a name mismatch decided by somebody who is neither the account's owner nor who added it (0255 says the same).
//   reveal            — the reviewer may fetch the bank's registered name from RazorpayX to look at it, on purpose and audited; it is
//                       returned to that reviewer once and stored nowhere.
// The bank's registered name exists only in memory, for one comparison. It is never written to a table, an audit row, an outbox
// payload, an idempotency record or a log line.
import { Inject, Injectable, Logger } from '@nestjs/common';
import { UNIT_OF_WORK, UnitOfWork, TxContext } from '../../../core/database/unit-of-work';
import { OUTBOX_WRITER, OutboxWriter } from '../../../core/outbox/outbox.writer';
import { AuditWriter } from '../../../core/audit/audit.writer';
import { uuidv7 } from '../../../core/database/uuid.util';
import { FlagsService } from '../../../core/feature-flags/flags.service';
import { FUND_ACCOUNT_VALIDATOR, FundAccountValidator, FavResult } from '../gateway/fund-account-validation.port';
import { BankValidationRepository, BankValidationRow } from '../repositories/bank-validation.repository';
import { UserRepository } from '../repositories/user.repository';
import { KYC_SPEND_GATE, KycSpendGate } from './kyc-spend.service';
import { KYC_SPEND_SETTING_KEYS, intSettingOrNull, kycBudgetDay } from '../domain/kyc-spend';
import { decideNameMatch, nameMatchRuleOf } from '../domain/name-match';
import {
  BankValidationStatus, assertBankValidationTransition, bankGateView, BankGateView, bankReviewRefusals, isTerminalBankValidation,
  outcomeOf, pennyNameResultFor, bankValidationPasses,
} from '../domain/bank-validation.state';
import { BankValidationNotFoundError, BankValidationReviewRefusedError } from '../domain/identity.errors';

export const KYC_BANK_VALIDATION_FLAG = 'kyc_bank_validation';
export const BANK_SETTING_KEYS = {
  depositPaise: 'kyc.bank_validation.deposit_paise',
  nameRule: 'kyc.bank_name_match_rule',
  pollAfterMinutes: 'kyc.bank_validation.poll_after_minutes',
} as const;
/** The documented default deposit (paise) — used only if the setting row is missing (0255 not applied). */
const DOCUMENTED_DEPOSIT_PAISE = 100;

export interface BankCheckView { validationId: string | null; status: BankValidationStatus | 'not_started'; gate: BankGateView }

@Injectable()
export class BankValidationService {
  private readonly log = new Logger(BankValidationService.name);
  constructor(
    @Inject(UNIT_OF_WORK) private readonly uow: UnitOfWork,
    @Inject(OUTBOX_WRITER) private readonly outbox: OutboxWriter,
    @Inject(FUND_ACCOUNT_VALIDATOR) private readonly validator: FundAccountValidator,
    @Inject(KYC_SPEND_GATE) private readonly spend: KycSpendGate,
    private readonly audit: AuditWriter,
    private readonly repo: BankValidationRepository,
    private readonly users: UserRepository,
    private readonly flags: FlagsService,
  ) {}

  private get paid(): boolean { return this.validator.providerCode !== 'sandbox'; }

  private async switchOn(tenantId: string, userId?: string): Promise<boolean> {
    return this.flags.isEnabled(KYC_BANK_VALIDATION_FLAG, { tenantId, userId });
  }

  /** The gate's answer for one account, by name. */
  async view(tenantId: string, bankAccountId: string, userId?: string): Promise<BankCheckView> {
    const on = await this.switchOn(tenantId, userId);
    return this.uow.run(tenantId, async (tx) => {
      const a = await this.repo.accountForUpdate(tx, bankAccountId);
      const latest = a ? await this.repo.latestForAccount(tx, tenantId, bankAccountId) : null;
      return {
        validationId: latest?.id ?? null, status: latest?.status ?? 'not_started',
        gate: bankGateView({ pennyVerifiedAt: a?.pennyVerifiedAt ?? null, pennyNameResult: a?.pennyNameResult ?? null }, latest?.status ?? null, on),
      };
    }, { userId });
  }

  /** Ask for the ₹1 check on a bank account (idempotent per account per IST day). Never throws for a vendor outage: it degrades. */
  async request(tenantId: string, actorUserId: string, bankAccountId: string, at: Date = new Date()): Promise<BankCheckView> {
    // (1) the founder's switch — OFF: no call, nothing written, the gate says so by name
    if (!(await this.switchOn(tenantId, actorUserId))) return this.view(tenantId, bankAccountId, actorUserId);

    // (2) the account, the day, and a check already asked for today (our idempotency key — RazorpayX documents none)
    const pre = await this.uow.run(tenantId, async (tx) => {
      const a = await this.repo.accountForUpdate(tx, bankAccountId);
      if (!a) throw new BankValidationNotFoundError(bankAccountId);
      const tz = await this.repo.setting(tx, KYC_SPEND_SETTING_KEYS.timezone);
      const day = kycBudgetDay(at, typeof tz === 'string' && tz ? tz : 'Asia/Kolkata');
      const existing = await this.repo.forDay(tx, tenantId, bankAccountId, day);
      const deposit = intSettingOrNull(await this.repo.setting(tx, BANK_SETTING_KEYS.depositPaise)) ?? DOCUMENTED_DEPOSIT_PAISE;
      return { a, day, existing, deposit };
    }, { userId: actorUserId });
    if (pre.existing) return this.view(tenantId, bankAccountId, actorUserId);
    const verifiedAlready = pre.a.pennyVerifiedAt && (pre.a.pennyNameResult === 'match' || pre.a.pennyNameResult === 'manual_approved');
    // a UPI destination is not a RazorpayX fund account here (VPA validation is not built — the account stays unverified, by name)
    if (verifiedAlready || pre.a.accountKind !== 'bank') return this.view(tenantId, bankAccountId, actorUserId);

    // (3) the platform's spend (D-14): the price and the cap are DB settings; NULL ⇒ refused by name, nothing sent, nothing written
    const costPaise = (await this.spend.reserveSpend(tenantId, 'bank_validation', this.paid, at)).paise;   // KycSpendRefusedError by name

    // (4) the day's row — `requested` — then the vendor call OUTSIDE the transaction
    const id = uuidv7();
    const inserted = await this.uow.run(tenantId, (tx) => this.repo.insertRequested(tx, {
      id, tenantId, bankAccountId, userId: pre.a.userId, requestedBy: actorUserId, providerCode: this.validator.providerCode,
      budgetDay: pre.day, amountPaise: pre.deposit, costPaise: this.paid ? costPaise : null,
    }), { userId: actorUserId });
    if (!inserted) return this.view(tenantId, bankAccountId, actorUserId);   // a concurrent request won the day's row

    let fav: FavResult | null = null; let failure: string | null = null;
    try {
      fav = await this.validator.requestValidation({ fundAccountId: pre.a.vaultRef, amountPaise: pre.deposit, validationId: id, tenantId });
    } catch (e) {
      failure = String((e as { details?: { reason?: string } })?.details?.reason ?? (e as { code?: string })?.code ?? 'vendor_unavailable').toLowerCase().slice(0, 80);
      this.log.warn(`bank check ${id}: vendor request failed (${failure})`);   // ids and a reason only — never an account or a name
    }

    await this.uow.run(tenantId, async (tx) => {
      const row = await this.repo.getForUpdate(tx, tenantId, id);
      if (!row) return;
      if (!fav) { await this.move(tx, row, 'failed', { failureReason: failure ?? 'vendor_unavailable', completed: true }, actorUserId); return; }
      await this.move(tx, row, 'created', { providerRef: fav.favId }, actorUserId);
      if (fav.status !== 'created') await this.applyTx(tx, { ...row, status: 'created', version: row.version + 1, providerRef: fav.favId }, fav, 'request', actorUserId);
    }, { userId: actorUserId });
    return this.view(tenantId, bankAccountId, actorUserId);
  }

  /** The signed webhook's entry (the signature was verified on the existing RazorpayX webhook path BEFORE this is called). */
  async applyWebhook(fav: FavResult): Promise<{ outcome: 'applied' | 'unchanged' | 'ignored'; status?: BankValidationStatus }> {
    // the tenant comes from OUR row (0255's definer), never from the payload's notes
    const ctx = await this.uow.run('', (tx) => this.repo.contextForProviderRef(tx, this.validator.providerCode, fav.favId));
    if (!ctx) return { outcome: 'ignored' };
    return this.applyById(ctx.tenantId, ctx.validationId, fav, 'webhook');
  }

  async applyById(tenantId: string, validationId: string, fav: FavResult, via: 'webhook' | 'poll'): Promise<{ outcome: 'applied' | 'unchanged' | 'ignored'; status?: BankValidationStatus }> {
    return this.uow.run(tenantId, async (tx) => {
      const row = await this.repo.getForUpdate(tx, tenantId, validationId);
      if (!row || row.providerRef !== fav.favId) return { outcome: 'ignored' as const };
      if (row.status !== 'created') return { outcome: 'unchanged' as const, status: row.status };   // replay / already decided
      const to = await this.applyTx(tx, row, fav, via, 'system');
      return { outcome: to === row.status ? 'unchanged' as const : 'applied' as const, status: to };
    }, { userId: 'system' });
  }

  /** Map a vendor result through OUR name rule and the state machine. Returns the status the check is now in. */
  private async applyTx(tx: TxContext, row: BankValidationRow, fav: FavResult, via: string, actor: string): Promise<BankValidationStatus> {
    const kycName = row.userId ? await this.users.fullNameTx(tx, row.userId) : null;
    const rule = nameMatchRuleOf(await this.repo.setting(tx, BANK_SETTING_KEYS.nameRule));
    // the registered name is compared HERE and dropped: `verdict` carries a boolean and a reason, never a name
    const verdict = decideNameMatch(kycName, fav.registeredName, rule, fav.nameMatchScore);
    const o = outcomeOf({ vendorStatus: fav.status, accountStatus: fav.accountStatus, nameMatch: verdict.match }, fav.failureReason);
    if (o.status === 'created') return row.status;
    await this.move(tx, row, o.status, {
      accountStatus: fav.accountStatus, nameMatch: fav.status === 'completed' ? verdict.match : null, nameMatchScore: fav.nameMatchScore,
      nameRule: rule, utr: fav.utr, failureReason: 'reason' in o ? o.reason : null, completed: true,
    }, actor, via);
    return o.status;
  }

  /** One status move: the state machine, the row, the account's gate columns, the audit row and the outbox event — one transaction. */
  private async move(tx: TxContext, row: BankValidationRow, to: BankValidationStatus, f: {
    providerRef?: string | null; accountStatus?: string | null; nameMatch?: boolean | null; nameMatchScore?: number | null; nameRule?: string | null;
    utr?: string | null; failureReason?: string | null; completed?: boolean; reviewedBy?: string | null; reviewNote?: string | null;
  }, actor: string, via = 'service'): Promise<void> {
    assertBankValidationTransition(row.status, to);
    const ok = await this.repo.update(tx, { id: row.id, tenantId: row.tenantId, version: row.version, status: to, ...f });
    if (!ok) throw new BankValidationNotFoundError(row.id);
    const nameResult = pennyNameResultFor(to);
    if (nameResult) await this.repo.writeAccountResult(tx, row.bankAccountId, { nameResult, validationId: row.id, verified: bankValidationPasses(to) });
    await this.audit.write(tx, {
      tenantId: row.tenantId, actorUserId: actor, action: `identity.bank.validation.${to}`, entityType: 'bank_account_validation', entityId: row.id,
      oldValue: { status: row.status }, newValue: { status: to, via, bankAccountId: row.bankAccountId, accountStatus: f.accountStatus ?? null,
        nameMatch: f.nameMatch ?? null, nameMatchScore: f.nameMatchScore ?? null, nameRule: f.nameRule ?? null, failureReason: f.failureReason ?? null },
      reason: f.reviewNote ?? null, ip: null,
    });
    if (isTerminalBankValidation(to) || to === 'name_mismatch') {
      await this.outbox.write(tx, { tenantId: row.tenantId, aggregateType: 'bank_account_validation', aggregateId: row.id, eventType: 'identity.bank_validation_decided',
        payload: { v: 1, validationId: row.id, bankAccountId: row.bankAccountId, userId: row.userId, status: to, verified: bankValidationPasses(to) } });
    }
  }

  /** The poll fallback: checks still `created` after N minutes are fetched by id. Degrades — counts failures, never throws. */
  async pollTenant(tenantId: string, limit = 100): Promise<{ checked: number; applied: number; failed: number }> {
    let rows: BankValidationRow[] = [];
    try {
      rows = await this.uow.run(tenantId, async (tx) => {
        const mins = intSettingOrNull(await this.repo.setting(tx, BANK_SETTING_KEYS.pollAfterMinutes)) ?? 30;
        return this.repo.stuckCreated(tx, tenantId, mins, limit);
      }, { userId: 'system' });
    } catch { return { checked: 0, applied: 0, failed: 1 }; }
    let applied = 0, failed = 0;
    for (const r of rows) {
      try {
        const fav = await this.validator.fetchValidation(r.providerRef!);
        const out = await this.applyById(tenantId, r.id, fav, 'poll');
        if (out.outcome === 'applied') applied++;
      } catch { failed++; }
    }
    return { checked: rows.length, applied, failed };
  }

  /** The desk's queue: name mismatches waiting for a second person. No registered name in it. */
  async mismatches(tenantId: string, limit = 50) {
    return this.uow.run(tenantId, (tx) => this.repo.mismatches(tx, tenantId, limit)).then((rows) => rows.map((r) => ({
      validationId: r.id, bankAccountId: r.bankAccountId, userId: r.userId, accountLast4: r.accountLast4, kycName: r.kycName, holderNameTyped: r.holderName,
      nameMatchScore: r.nameMatchScore, nameRule: r.nameRule, requestedBy: r.requestedBy, createdAt: r.createdAt,
    })));
  }

  /** The reviewer looks at the bank's registered name — fetched live, audited with a reason, returned once, stored nowhere. */
  async reveal(tenantId: string, actor: { userId: string; canReview: boolean }, validationId: string, reason: string): Promise<{ registeredName: string | null; nameMatchScore: number | null }> {
    const row = await this.uow.run(tenantId, (tx) => this.repo.get(tx, tenantId, validationId), { userId: actor.userId });
    if (!row || !row.providerRef) throw new BankValidationNotFoundError(validationId);
    const refusals = bankReviewRefusals(row, actor, reason).filter((r) => r !== 'NOT_A_MISMATCH');
    if (refusals.length) throw new BankValidationReviewRefusedError(refusals);
    const fav = await this.validator.fetchValidation(row.providerRef);
    await this.uow.run(tenantId, (tx) => this.audit.write(tx, {
      tenantId, actorUserId: actor.userId, action: 'identity.bank.validation.revealed', entityType: 'bank_account_validation', entityId: row.id,
      newValue: { revealed: 'registered_name' }, reason, ip: null,
    }), { userId: actor.userId });
    return { registeredName: fav.registeredName, nameMatchScore: fav.nameMatchScore };
  }

  /** A second person decides a name mismatch. Every refusal at once; nothing written when refused. */
  async review(tenantId: string, actor: { userId: string; canReview: boolean }, validationId: string, decision: 'approve' | 'reject', note: string): Promise<BankCheckView> {
    const bankAccountId = await this.uow.run(tenantId, async (tx) => {
      const row = await this.repo.getForUpdate(tx, tenantId, validationId);
      if (!row) throw new BankValidationNotFoundError(validationId);
      const refusals = bankReviewRefusals(row, actor, note);
      if (refusals.length) throw new BankValidationReviewRefusedError(refusals);
      await this.move(tx, row, decision === 'approve' ? 'manual_approved' : 'manual_rejected', { reviewedBy: actor.userId, reviewNote: note.trim().slice(0, 500) }, actor.userId, 'desk');
      return row.bankAccountId;
    }, { userId: actor.userId });
    return this.view(tenantId, bankAccountId, actor.userId);
  }
}
