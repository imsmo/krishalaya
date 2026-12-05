// apps/admin-api/src/modules/org-kyc-ops/org-kyc-ops.controller.ts · PC-56 KYC-1c (founder D-10) · the platform's organisation KYC desk
// (Law 11 — certifying an organisation is a platform act; it never exists in apps/api, whose desk keeps refusing self-certification).
// Reads need tenant.read; every act needs tenant.manage + step-up re-auth, and leaves an audit row.
//   GET  /v1/org-kyc                     the queue (pending by default; awaiting=request|approval)
//   GET  /v1/org-kyc/:id                 one document + its decision history + the organisation's verification
//   POST /v1/org-kyc/:id/reveal          open the scan (reason ≥ 20 chars) — a 120 s signed link; recorded
//   POST /v1/org-kyc/:id/request         operator A proposes verify, or reject with a coded ground
//   POST /v1/org-kyc/:id/approve         a DIFFERENT operator B applies it (409 SECOND_PERSON_REQUIRED for A)
//   POST /v1/org-kyc/:id/cancel          A withdraws their own pending request
import { Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Req, UseGuards } from '@nestjs/common';
import { AdminAuthGuard, AdminRequestContext } from '../../core/auth/admin-auth.guard';
import { StepUpReauthGuard } from '../../core/auth/step-up-reauth.guard';
import { OwnerPermissionsGuard, RequireOwnerPermission, OwnerPermissions } from '../../core/rbac/owner-roles';
import { ZodBody, ZodQuery } from '../../core/http/zod.pipe';
import { OrgKycOpsService } from './services/org-kyc-ops.service';
import {
  ApproveDto, ApproveSchema, QueryOrgKycDto, QueryOrgKycSchema, RequestDecisionDto, RequestDecisionSchema, RevealDto, RevealSchema,
} from './dto/org-kyc-ops.dto';

const admin = (req: any): AdminRequestContext => req.admin;

@Controller({ path: 'org-kyc', version: '1' })
@UseGuards(AdminAuthGuard, OwnerPermissionsGuard)
export class OrgKycOpsController {
  constructor(private readonly svc: OrgKycOpsService) {}

  @Get() @RequireOwnerPermission(OwnerPermissions.TenantRead)
  list(@ZodQuery(QueryOrgKycSchema) q: QueryOrgKycDto) { return this.svc.list(q).then((data) => ({ data })); }

  @Get(':id') @RequireOwnerPermission(OwnerPermissions.TenantRead)
  get(@Param('id', ParseUUIDPipe) id: string) { return this.svc.get(id).then((data) => ({ data })); }

  @Post(':id/reveal') @HttpCode(200) @RequireOwnerPermission(OwnerPermissions.TenantManage) @UseGuards(StepUpReauthGuard)
  reveal(@Req() req: any, @Param('id', ParseUUIDPipe) id: string, @ZodBody(RevealSchema) b: RevealDto) {
    return this.svc.reveal(admin(req), id, b.reason).then((data) => ({ data }));
  }

  @Post(':id/request') @HttpCode(200) @RequireOwnerPermission(OwnerPermissions.TenantManage) @UseGuards(StepUpReauthGuard)
  request(@Req() req: any, @Param('id', ParseUUIDPipe) id: string, @ZodBody(RequestDecisionSchema) b: RequestDecisionDto) {
    return this.svc.request(admin(req), id, b).then((data) => ({ data }));
  }

  @Post(':id/approve') @HttpCode(200) @RequireOwnerPermission(OwnerPermissions.TenantManage) @UseGuards(StepUpReauthGuard)
  approve(@Req() req: any, @Param('id', ParseUUIDPipe) id: string, @ZodBody(ApproveSchema) b: ApproveDto) {
    return this.svc.approve(admin(req), id, b.reason).then((data) => ({ data }));
  }

  @Post(':id/cancel') @HttpCode(200) @RequireOwnerPermission(OwnerPermissions.TenantManage) @UseGuards(StepUpReauthGuard)
  cancel(@Req() req: any, @Param('id', ParseUUIDPipe) id: string, @ZodBody(ApproveSchema) b: ApproveDto) {
    return this.svc.cancel(admin(req), id, b.reason).then((data) => ({ data }));
  }
}
