// modules/identity/controllers/v1/bank-accounts.controller.ts · tokenised payout destinations.
import { Controller, Get, Headers, Param, ParseUUIDPipe, Post, UseGuards } from '@nestjs/common';
import { Inject } from '@nestjs/common';
import { AuthGuard } from '../../../../core/auth/auth.guard';
import { PermissionsGuard } from '../../../../core/auth/permissions.guard';
import { ZodBody } from '../../../../core/http/zod.pipe';
import { CurrentContext } from '../../../../core/tenancy-context/current-context.decorator';
import { RequestContext } from '../../../../core/tenancy-context/request-context';
import { IDEMPOTENCY_SERVICE, IdempotencyService } from '../../../../core/idempotency/idempotency.service';
import { BadRequestError, NotFoundError } from '../../../../shared/errors/app-error';
import { BankAccountService } from '../../services/bank-account.service';
import { CreateBankAccountSchema, CreateBankAccountDto } from '../../dto/create-bank-account.dto';
import { TokeniseBankAccountSchema, TokeniseBankAccountDto } from '../../dto/tokenise-bank-account.dto';

@Controller({ path: 'bank-accounts', version: '1' })
@UseGuards(AuthGuard, PermissionsGuard)
export class BankAccountsController {
  constructor(private readonly banks: BankAccountService, @Inject(IDEMPOTENCY_SERVICE) private readonly idem: IdempotencyService) {}
  @Get() list(@CurrentContext() ctx: RequestContext) { return this.banks.list(ctx.tenantId, ctx.userId).then((data) => ({ data })); }
  /** Add a UPI destination (PC-56 KYC-1a E-6: the server derives its reference; a client-supplied vaultRef is refused by name). */
  @Post() async add(@CurrentContext() ctx: RequestContext, @Headers('idempotency-key') key: string, @ZodBody(CreateBankAccountSchema) dto: CreateBankAccountDto) {
    if (!key) throw new BadRequestError('Idempotency-Key header required');
    const data = await this.idem.remember(key, ctx.userId, 'identity.bank.add', () => this.banks.add(ctx.tenantId, ctx.userId, dto));
    return { data };
  }
  /** P1-16 · add a FULL bank account: send the raw account number + IFSC ONCE; the server tokenises it at the
   *  gateway and stores ONLY the vault ref + last-4 (raw number never persisted/logged). Idempotency-keyed. */
  @Post('tokenise') async addFull(@CurrentContext() ctx: RequestContext, @Headers('idempotency-key') key: string, @ZodBody(TokeniseBankAccountSchema) dto: TokeniseBankAccountDto) {
    if (!key) throw new BadRequestError('Idempotency-Key header required');
    const data = await this.idem.remember(key, ctx.userId, 'identity.bank.tokenise', () => this.banks.addFullBankAccount(ctx.tenantId, ctx.userId, dto));
    return { data };
  }
  /** PC-56 KYC-1b (E-3) · ask for the ₹1 check on one of MY accounts (idempotent per account per day; switch OFF → the gate says
   *  BANK_NOT_VERIFIED · switched_off and nothing is sent). Another person's account → 404. */
  @Post(':id/check') async check(@CurrentContext() ctx: RequestContext, @Headers('idempotency-key') key: string, @Param('id', new ParseUUIDPipe()) id: string) {
    if (!key) throw new BadRequestError('Idempotency-Key header required');
    const data = await this.idem.remember(key, ctx.userId, 'identity.bank.check', () => this.banks.requestCheck(ctx.tenantId, ctx.userId, id));
    if (data === null) throw new NotFoundError('Bank account not found', { id });
    return { data };
  }
}
