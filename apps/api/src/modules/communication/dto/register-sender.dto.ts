// modules/communication/dto/register-sender.dto.ts · PC-56 NOTIFY-1c (founder D-12) · zod .strict() — a tenant's own sender. The shape only;
// the rules (a real domain, a 6-letter DLT header, one live sender per channel) are `reviewSenderForm`'s, refused by name.
import { z } from 'zod';
export const RegisterSenderSchema = z.object({
  channel: z.enum(['email', 'sms']),
  displayName: z.string().min(1).max(200),
  fromDomain: z.string().max(253).optional(),
  fromLocalPart: z.string().max(64).optional(),
  smsHeader: z.string().max(12).optional(),
}).strict();
export type RegisterSenderDto = z.infer<typeof RegisterSenderSchema>;
