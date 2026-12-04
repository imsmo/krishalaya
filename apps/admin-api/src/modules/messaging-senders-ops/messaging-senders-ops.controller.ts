// apps/admin-api/src/modules/messaging-senders-ops/messaging-senders-ops.controller.ts · PC-56 NOTIFY-1c (founder D-12) · the platform
// operator's view of every tenant's own messaging sender (Law 11 — this act never exists in apps/api). Reads need providers.read; every
// write needs providers.manage + step-up re-auth, a reason, and leaves an audit row.
//   GET  /v1/messaging-senders                     the queue (filter by status / channel / tenant)
//   POST /v1/messaging-senders/:id/request-verify  an SMS header's DLT paperwork was checked (operator 1)
//   POST /v1/messaging-senders/:id/approve         a DIFFERENT operator approves it → verified (maker ≠ checker, 409 otherwise)
//   POST /v1/messaging-senders/:id/disable         the kill-switch: the router uses the platform sender again at the next dispatch
import { Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Req, UseGuards } from '@nestjs/common';
import { AdminAuthGuard, AdminRequestContext } from '../../core/auth/admin-auth.guard';
import { StepUpReauthGuard } from '../../core/auth/step-up-reauth.guard';
import { OwnerPermissionsGuard, RequireOwnerPermission, OwnerPermissions } from '../../core/rbac/owner-roles';
import { ZodBody, ZodQuery } from '../../core/http/zod.pipe';
import { SenderOpsService } from './services/sender-ops.service';
import { QuerySendersDto, QuerySendersSchema, SenderActDto, SenderActSchema } from './dto/sender-ops.dto';

const admin = (req: any): AdminRequestContext => req.admin;

@Controller({ path: 'messaging-senders', version: '1' })
@UseGuards(AdminAuthGuard, OwnerPermissionsGuard)
export class MessagingSendersOpsController {
  constructor(private readonly svc: SenderOpsService) {}

  @Get() @RequireOwnerPermission(OwnerPermissions.ProvidersRead)
  list(@ZodQuery(QuerySendersSchema) q: QuerySendersDto) { return this.svc.list(q).then((data) => ({ data })); }

  @Post(':id/request-verify') @HttpCode(200) @RequireOwnerPermission(OwnerPermissions.ProvidersManage) @UseGuards(StepUpReauthGuard)
  requestVerify(@Req() req: any, @Param('id', ParseUUIDPipe) id: string, @ZodBody(SenderActSchema) b: SenderActDto) {
    return this.svc.requestVerify(admin(req), id, b.reason).then((data) => ({ data }));
  }

  @Post(':id/approve') @HttpCode(200) @RequireOwnerPermission(OwnerPermissions.ProvidersManage) @UseGuards(StepUpReauthGuard)
  approve(@Req() req: any, @Param('id', ParseUUIDPipe) id: string, @ZodBody(SenderActSchema) b: SenderActDto) {
    return this.svc.approve(admin(req), id, b.reason).then((data) => ({ data }));
  }

  @Post(':id/disable') @HttpCode(200) @RequireOwnerPermission(OwnerPermissions.ProvidersManage) @UseGuards(StepUpReauthGuard)
  disable(@Req() req: any, @Param('id', ParseUUIDPipe) id: string, @ZodBody(SenderActSchema) b: SenderActDto) {
    return this.svc.disable(admin(req), id, b.reason).then((data) => ({ data }));
  }
}
