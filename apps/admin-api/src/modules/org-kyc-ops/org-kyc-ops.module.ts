// apps/admin-api/src/modules/org-kyc-ops/org-kyc-ops.module.ts · PC-56 KYC-1c (founder D-10) · the platform's organisation KYC desk:
// two operators certify an organisation's documents (maker ≠ checker), every reveal recorded. Mounts under AdminCoreModule.
import { Module } from '@nestjs/common';
import { OrgKycOpsController } from './org-kyc-ops.controller';
import { OrgKycOpsRepository } from './repositories/org-kyc-ops.repository';
import { OrgKycOpsService } from './services/org-kyc-ops.service';

@Module({ controllers: [OrgKycOpsController], providers: [OrgKycOpsRepository, OrgKycOpsService] })
export class OrgKycOpsModule {}
