// apps/admin-api/src/modules/messaging-senders-ops/dto/sender-ops.dto.ts · zod .strict() request schemas (PC-56 NOTIFY-1c, D-12).
import { z } from 'zod';

export const QuerySendersSchema = z.object({
  status: z.enum(['pending', 'verified', 'failed', 'disabled']).optional(),
  channel: z.enum(['email', 'sms']).optional(),
  tenantId: z.uuid().optional(),
  limit: z.coerce.number().int().min(1).max(100).prefault(50),
}).strict();
export type QuerySendersDto = z.infer<typeof QuerySendersSchema>;

export const SenderActSchema = z.object({ reason: z.string().trim().min(3).max(300) }).strict();
export type SenderActDto = z.infer<typeof SenderActSchema>;
