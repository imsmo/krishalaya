// modules/communication/controllers/v1/tenant-senders.controller.ts · PC-56 NOTIFY-1c (founder D-12, N1-B17) · THE TENANT'S OWN SENDER.
//   GET  /v1/communication/senders              this tenant's senders (email domain / SMS header), each with its DNS records and status
//   POST /v1/communication/senders              register one (Idempotency-Key honoured; audited; one LIVE sender per channel)
//   POST /v1/communication/senders/:id/refresh  "Check now" — SES's DKIM status for an email domain (an SMS header is verified only by two
//                                               platform operators, in the admin realm — Law 11)
// `tenant.settings` (the tenant administrator), the tenant from the JWT (Law 1). Behind `tenant_own_sender` (Law 10): OFF → 404.
import { Body, Controller, Get, Headers, Param, ParseUUIDPipe, Post, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { AuthGuard } from '../../../../core/auth/auth.guard';
import { PermissionsGuard, RequirePermissions } from '../../../../core/auth/permissions.guard';
import { FeatureFlag, FeatureFlagGuard } from '../../../../core/feature-flags/flags.guard';
import { clientIpOf } from '../../../../core/http/client-ip';
import { ZodBody } from '../../../../core/http/zod.pipe';
import { CurrentContext } from '../../../../core/tenancy-context/current-context.decorator';
import { RequestContext } from '../../../../core/tenancy-context/request-context';
import { TenantSenderService } from '../../services/tenant-sender.service';
import { RegisterSenderSchema, RegisterSenderDto } from '../../dto/register-sender.dto';

export const TENANT_OWN_SENDER_FLAG = 'tenant_own_sender';

@Controller({ path: 'communication/senders', version: '1' })
@UseGuards(AuthGuard, PermissionsGuard, FeatureFlagGuard)
@FeatureFlag(TENANT_OWN_SENDER_FLAG)
@RequirePermissions('tenant.settings')
export class TenantSendersController {
  constructor(private readonly svc: TenantSenderService) {}

  @Get()
  list(@CurrentContext() ctx: RequestContext) { return this.svc.list(ctx.tenantId).then((data) => ({ data })); }

  @Post()
  register(@CurrentContext() ctx: RequestContext, @Req() r: Request, @Headers('idempotency-key') key: string | undefined, @ZodBody(RegisterSenderSchema) dto: RegisterSenderDto) {
    return this.svc.register(ctx.tenantId, dto, { userId: ctx.userId, idemKey: key ?? null, ip: clientIpOf(r) || null }).then((data) => ({ data }));
  }

  @Post(':id/refresh')
  refresh(@CurrentContext() ctx: RequestContext, @Req() r: Request, @Param('id', ParseUUIDPipe) id: string, @Body() _b: unknown) {
    void _b; // kept: the route declares a body (Nest decorator contract); the handler reads nothing from it
    return this.svc.refresh(ctx.tenantId, id, { userId: ctx.userId, ip: clientIpOf(r) || null }).then((data) => ({ data }));
  }
}
