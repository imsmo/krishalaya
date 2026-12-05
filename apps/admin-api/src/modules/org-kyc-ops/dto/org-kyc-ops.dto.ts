// apps/admin-api/src/modules/org-kyc-ops/dto/org-kyc-ops.dto.ts · zod .strict() request schemas (PC-56 KYC-1c, D-10).
import { z } from 'zod';

export const QueryOrgKycSchema = z.object({
  status: z.enum(['pending', 'verified', 'rejected', 'expired']).prefault('pending'),
  tenantId: z.uuid().optional(),
  awaiting: z.enum(['request', 'approval']).optional(),
  limit: z.coerce.number().int().min(1).max(100).prefault(50),
}).strict();
export type QueryOrgKycDto = z.infer<typeof QueryOrgKycSchema>;

/** A reveal names why the operator is opening a cooperative's document (≥ 20 characters — the 0180 reveal rule). */
export const RevealSchema = z.object({ reason: z.string().trim().min(20).max(500) }).strict();
export type RevealDto = z.infer<typeof RevealSchema>;

export const RequestDecisionSchema = z.object({
  act: z.enum(['verify', 'reject']),
  reasonCode: z.string().trim().min(2).max(60).optional(),
  note: z.string().trim().min(3).max(500).optional(),
}).strict().refine((v) => v.act !== 'reject' || !!v.reasonCode, { message: 'reasonCode required when rejecting', path: ['reasonCode'] });
export type RequestDecisionDto = z.infer<typeof RequestDecisionSchema>;

export const ApproveSchema = z.object({ reason: z.string().trim().min(3).max(300) }).strict();
export type ApproveDto = z.infer<typeof ApproveSchema>;
