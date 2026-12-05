// modules/identity/dto/ekyc.dto.ts · eKYC request bodies (zod .strict — reject unknown keys).
// PC-56 KYC-1b (E-1, D-6): Aadhaar is checked ONLY through DigiLocker — the start body carries no Aadhaar number and the OTP route is
// retired. A PAN / GSTIN is accepted ONLY here, handed straight to the service → provider, and never persisted (masked + last-4 only).
import { z } from 'zod';

export const StartEkycSchema = z.object({
  docType: z.literal('aadhaar'),
  // no `idNumber` (D-6) and no `fullName` (KYC-1a E-7): .strict() refuses a body that still sends either.
}).strict();
export type StartEkycDto = z.infer<typeof StartEkycSchema>;

export const PanCheckSchema = z.object({ pan: z.string().trim().min(10).max(12) }).strict();
export type PanCheckDto = z.infer<typeof PanCheckSchema>;

export const GstinCheckSchema = z.object({ gstin: z.string().trim().min(15).max(20) }).strict();
export type GstinCheckDto = z.infer<typeof GstinCheckSchema>;
