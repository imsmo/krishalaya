// apps/admin-api/src/modules/ops-notices/ops-notices.controller.ts · PC-56 FOLLOW-2b — the platform's open ops notices, every kind.
// Read = ops.notices.read; acknowledge = ops.notices.manage + step-up + a reason (audited). Founder N-Q1: both granted to
// super_admin ('*') and platform_support_oversight. Not money — no hardware key.
import { Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Req, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import { AdminAuthGuard } from '../../core/auth/admin-auth.guard';
import { StepUpReauthGuard } from '../../core/auth/step-up-reauth.guard';
import { OwnerPermissionsGuard, RequireOwnerPermission, OwnerPermissions } from '../../core/rbac/owner-roles';
import { ZodBody, ZodQuery } from '../../core/http/zod.pipe';
import { OpsNoticesService, OPS_NOTICE_SCOPES } from './ops-notices.service';

const ListSchema = z.object({
  scope: z.enum(OPS_NOTICE_SCOPES).optional(),
  kind: z.string().regex(/^[a-z0-9_]{1,40}$/).optional(),
  limit: z.coerce.number().int().min(1).max(200).prefault(100),
}).strict();
const AckSchema = z.object({ reason: z.string().max(300) }).strict();

@Controller('ops-notices')
@UseGuards(AdminAuthGuard, OwnerPermissionsGuard)
export class OpsNoticesController {
  constructor(private readonly svc: OpsNoticesService) {}

  @Get() @RequireOwnerPermission(OwnerPermissions.OpsNoticesRead)
  list(@ZodQuery(ListSchema) q: z.infer<typeof ListSchema>) {
    return this.svc.listOpen({ scope: q.scope, kind: q.kind, limit: q.limit }).then((data) => ({ data }));
  }

  @Post(':id/acknowledge') @HttpCode(200) @RequireOwnerPermission(OwnerPermissions.OpsNoticesManage) @UseGuards(StepUpReauthGuard)
  acknowledge(@Req() req: any, @Param('id', ParseUUIDPipe) id: string, @ZodBody(AckSchema) dto: z.infer<typeof AckSchema>) {
    return this.svc.acknowledge(req.admin ?? req, id, dto).then((data) => ({ data }));
  }
}
