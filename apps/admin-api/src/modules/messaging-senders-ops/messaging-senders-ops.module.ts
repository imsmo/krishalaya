// apps/admin-api/src/modules/messaging-senders-ops/messaging-senders-ops.module.ts · PC-56 NOTIFY-1c (founder D-12) · the operator's
// half of a tenant's own messaging sender: verify an SMS header (two people) and the kill-switch. Mounts under AdminCoreModule.
import { Module } from '@nestjs/common';
import { MessagingSendersOpsController } from './messaging-senders-ops.controller';
import { SenderOpsRepository } from './repositories/sender-ops.repository';
import { SenderOpsService } from './services/sender-ops.service';

@Module({ controllers: [MessagingSendersOpsController], providers: [SenderOpsRepository, SenderOpsService] })
export class MessagingSendersOpsModule {}
