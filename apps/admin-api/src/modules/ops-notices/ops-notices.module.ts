// PC-56 FOLLOW-2b · the platform's in-app ops notices: every kind readable, every kind acknowledgeable (audited).
import { Module } from '@nestjs/common';
import { OpsNoticesController } from './ops-notices.controller';
import { OpsNoticesService } from './ops-notices.service';

@Module({ controllers: [OpsNoticesController], providers: [OpsNoticesService] })
export class OpsNoticesModule {}
