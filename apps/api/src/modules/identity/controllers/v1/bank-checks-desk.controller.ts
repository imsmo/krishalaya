// modules/identity/controllers/v1/bank-checks-desk.controller.ts · PC-56 KYC-1b (E-3, D-13) · THE ₹1 CHECK'S NAME-MISMATCH DESK.
//
// A completed bank check whose registered name did not pass OUR rule waits here for a SECOND PERSON: never the account's owner, never
// the person who asked for the check (the service says so by name; 0255's trigger says it again underneath). The registered name is
// stored nowhere — `reveal` fetches it live from the vendor, audited with a reason, and returns it once. Behind the `kyc` flag; the
// writes need `kyc.review` and an Idempotency-Key. The reason and the note are at least 20 characters (FOLLOW-1e).
import { Controller, Get, Headers, Inject, Param, ParseUUIDPipe, Post, UseGuards } from '@nestjs/common';
import { AuthGuard } from '../../../../core/auth/auth.guard';
import { PermissionsGuard } from '../../../../core/auth/permissions.guard';
import { FeatureFlag, FeatureFlagGuard } from '../../../../core/feature-flags/flags.guard';
import { ZodBody } from '../../../../core/http/zod.pipe';
import { CurrentContext } from '../../../../core/tenancy-context/current-context.decorator';
import { RequestContext } from '../../../../core/tenancy-context/request-context';
import { IDEMPOTENCY_SERVICE, IdempotencyService } from '../../../../core/idempotency/idempotency.service';
import { BadRequestError } from '../../../../shared/errors/app-error';
import { BankValidationService } from '../../services/bank-validation.service';
import { KYC_REVIEW } from '../../services/kyc-desk.service';
import { BankValidationReviewRefusedError } from '../../domain/identity.errors';
import { BankCheckNoteDto, BankCheckNoteSchema, BankCheckRevealDto, BankCheckRevealSchema } from '../../dto/bank-check-desk.dto';

// PC-56 FOLLOW-1e (F-13): the bodies moved to dto/bank-check-desk.dto.ts with a 20-character floor (it was one character).
const needKey = (k?: string) => { if (!k) throw new BadRequestError('Idempotency-Key header required'); return k; };
const actorOf = (ctx: RequestContext) => ({ userId: ctx.userId, canReview: !!ctx.permissions && (ctx.permissions.has(KYC_REVIEW) || ctx.permissions.has('*')) });

@Controller({ path: 'kyc/desk/bank-checks', version: '1' })
@UseGuards(AuthGuard, PermissionsGuard, FeatureFlagGuard)
@FeatureFlag('kyc')
export class BankChecksDeskController {
  constructor(private readonly checks: BankValidationService, @Inject(IDEMPOTENCY_SERVICE) private readonly idem: IdempotencyService) {}

  @Get()
  async queue(@CurrentContext() ctx: RequestContext) {
    if (!actorOf(ctx).canReview) throw new BankValidationReviewRefusedError(['NO_PERMISSION']);
    return { data: await this.checks.mismatches(ctx.tenantId) };
  }

  @Post(':id/reveal')
  async reveal(@CurrentContext() ctx: RequestContext, @Param('id', new ParseUUIDPipe()) id: string, @ZodBody(BankCheckRevealSchema) dto: BankCheckRevealDto) {
    return { data: await this.checks.reveal(ctx.tenantId, actorOf(ctx), id, dto.reason) };
  }

  @Post(':id/approve')
  async approve(@CurrentContext() ctx: RequestContext, @Headers('idempotency-key') key: string, @Param('id', new ParseUUIDPipe()) id: string, @ZodBody(BankCheckNoteSchema) dto: BankCheckNoteDto) {
    const data = await this.idem.remember(needKey(key), ctx.userId, 'identity.bank_check.approve', () => this.checks.review(ctx.tenantId, actorOf(ctx), id, 'approve', dto.note));
    return { data };
  }

  @Post(':id/reject')
  async reject(@CurrentContext() ctx: RequestContext, @Headers('idempotency-key') key: string, @Param('id', new ParseUUIDPipe()) id: string, @ZodBody(BankCheckNoteSchema) dto: BankCheckNoteDto) {
    const data = await this.idem.remember(needKey(key), ctx.userId, 'identity.bank_check.reject', () => this.checks.review(ctx.tenantId, actorOf(ctx), id, 'reject', dto.note));
    return { data };
  }
}
