// modules/identity/services/bank-account.service.ts · tokenised payout destinations (owner-scoped).
import { Inject, Injectable, Optional } from '@nestjs/common';
import { BankValidationService, BankCheckView } from './bank-validation.service';
import { KycSpendRefusedError } from '../domain/identity.errors';
import { UNIT_OF_WORK, UnitOfWork } from '../../../core/database/unit-of-work';
import { AuditWriter } from '../../../core/audit/audit.writer';
import { uuidv7 } from '../../../core/database/uuid.util';
import { BankAccount, UPI_ID_RE, upiVaultRef } from '../domain/bank-account.entity';
import { BankAccountRepository } from '../repositories/bank-account.repository';
import { UserTenantRoleRepository } from '../repositories/user-tenant-role.repository';
import { CreateBankAccountDto } from '../dto/create-bank-account.dto';
import { TokeniseBankAccountDto } from '../dto/tokenise-bank-account.dto';
import { FUND_ACCOUNT_TOKENISER, FundAccountTokeniser } from '../gateway/fund-account-tokeniser.port';
import { BankAccountKycRequiredError, BankVaultRefFromClientError, BankAccountNeedsTokeniseError, BankUpiIdInvalidError } from '../domain/identity.errors';

@Injectable()
export class BankAccountService {
  constructor(
    @Inject(UNIT_OF_WORK) private readonly uow: UnitOfWork,
    @Inject(FUND_ACCOUNT_TOKENISER) private readonly tokeniser: FundAccountTokeniser,
    private readonly audit: AuditWriter,
    private readonly repo: BankAccountRepository,
    private readonly utr: UserTenantRoleRepository,
    // PC-56 KYC-1b (E-3): the ₹1 check, asked for right after a bank account is tokenised. Optional so the KYC-1a specs that build this
    // service with four collaborators keep compiling; without it an account simply stays unverified (the gate says so by name).
    @Optional() private readonly validation?: BankValidationService,
  ) {}
  /** KV-BL-067 follow-up: adding a NEW payout destination is gated on the caller's PAYEE role being verified (TENANT-9a's per-role
   *  `callerKycVerified`), checked BEFORE any side effect. PC-56 KYC-1a (E-6): a payout destination is never created from a vault
   *  reference the CLIENT supplies — any `vaultRef` in the body is refused by name; a bank account must use the tokenise route; a UPI
   *  destination is stored under a reference the SERVER derives from the VPA (unverified until KYC-1b). */
  async add(tenantId: string, userId: string, dto: CreateBankAccountDto) {
    if (dto.vaultRef !== undefined) throw new BankVaultRefFromClientError();
    if (dto.accountKind !== 'upi') throw new BankAccountNeedsTokeniseError();
    const upiId = (dto.upiId ?? '').trim();
    if (!UPI_ID_RE.test(upiId)) throw new BankUpiIdInvalidError();
    if (!(await this.utr.callerKycVerified(tenantId, userId))) throw new BankAccountKycRequiredError();
    const id = await this.uow.run(tenantId, async (tx) => {
      if (dto.isPrimary) await this.repo.unsetPrimary(tx, userId);
      const b = BankAccount.create({ id: uuidv7(), userId, tenantId: null, accountKind: 'upi', upiId, accountLast4: null, ifsc: null, holderName: dto.holderName ?? null, vaultRef: upiVaultRef(upiId), isPrimary: dto.isPrimary });
      await this.repo.insert(tx, b);
      await this.audit.write(tx, { tenantId, actorUserId: userId, action: 'identity.bank.upi_added', entityType: 'bank_account', entityId: b.id, newValue: { kind: 'upi', verified: false }, ip: null });
      return b.id;
    }, { userId });
    return { id };
  }

  /** P1-16 · add a FULL bank account: tokenise the raw account at the gateway FIRST (the raw number never touches
   *  our DB/logs), then persist ONLY the vault ref + last-4. Audited (no PII in the audit value — last4 only).
   *  KV-BL-067 follow-up: the KYC gate runs BEFORE the tokenise call — an unverified caller must never even
   *  reach the gateway (that call is itself a side effect: it mints a real vault token upstream). */
  async addFullBankAccount(tenantId: string, userId: string, dto: TokeniseBankAccountDto) {
    if (!(await this.utr.callerKycVerified(tenantId, userId))) throw new BankAccountKycRequiredError();
    const tok = await this.tokeniser.tokeniseBank({ accountNumber: dto.accountNumber, ifsc: dto.ifsc, holderName: dto.holderName });
    const id = await this.uow.run(tenantId, async (tx) => {
      if (dto.isPrimary) await this.repo.unsetPrimary(tx, userId);
      const b = BankAccount.create({ id: uuidv7(), userId, tenantId: null, accountKind: 'bank', upiId: null, accountLast4: tok.last4, ifsc: dto.ifsc, holderName: dto.holderName, vaultRef: tok.vaultRef, isPrimary: dto.isPrimary });
      await this.repo.insert(tx, b);
      // Audit the addition — NEVER the raw number; last4 + IFSC + provider only.
      await this.audit.write(tx, { tenantId, actorUserId: userId, action: 'identity.bank.tokenised', entityType: 'bank_account', entityId: b.id, newValue: { last4: tok.last4, ifsc: dto.ifsc, provider: this.tokeniser.providerCode }, ip: null });
      return b.id;
    }, { userId });
    // PC-56 KYC-1b (E-3 / E-4): ask for the ₹1 check. The account is saved whatever happens here: the switch OFF → no call and the gate
    // says `switched_off`; a refused spend (price / cap unset) → said by name; a vendor outage → the check is `failed` for today (degrade).
    return { id, verification: await this.checkFor(tenantId, userId, id) };
  }

  /** Ask (again) for the ₹1 check on one of MY bank accounts — idempotent per account per IST day. */
  async requestCheck(tenantId: string, userId: string, bankAccountId: string) {
    const mine = (await this.repo.listByUser(tenantId, userId)).some((b) => b.id === bankAccountId);
    if (!mine) return null;   // the controller answers 404 — not anybody else's account, no enumeration
    return this.checkFor(tenantId, userId, bankAccountId);
  }

  private async checkFor(tenantId: string, userId: string, bankAccountId: string): Promise<BankCheckView | { refused: string } | null> {
    if (!this.validation) return null;
    try { return await this.validation.request(tenantId, userId, bankAccountId); }
    catch (e) { if (e instanceof KycSpendRefusedError) return { refused: e.code }; throw e; }
  }

  list(tenantId: string, userId: string) { return this.repo.listByUser(tenantId, userId).then((rows) => rows.map((b) => b.toPublic())); }
}
