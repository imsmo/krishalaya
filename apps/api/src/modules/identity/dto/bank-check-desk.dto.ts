// modules/identity/dto/bank-check-desk.dto.ts · PC-56 FOLLOW-1e (F-13) · the bank-check desk's bodies.
// A reveal of the bank's registered name and a decision on a name mismatch are money-adjacent second-person acts, so the reason and the
// note carry the SAME 20-character floor as the KYC desk's reveal (and as the domain's own `BANK_REVIEW_MIN_NOTE`, which still judges the
// words again underneath). It was `min(1)`: a one-letter note reached the service. A shorter body is now a 400 at the door.
import { z } from 'zod';
import { BANK_REVIEW_MIN_NOTE } from '../domain/bank-validation.state';

export const BANK_DESK_MAX_WORDS = 500;
export const BankCheckNoteSchema = z.object({ note: z.string().trim().min(BANK_REVIEW_MIN_NOTE).max(BANK_DESK_MAX_WORDS) }).strict();
export type BankCheckNoteDto = z.infer<typeof BankCheckNoteSchema>;
export const BankCheckRevealSchema = z.object({ reason: z.string().trim().min(BANK_REVIEW_MIN_NOTE).max(BANK_DESK_MAX_WORDS) }).strict();
export type BankCheckRevealDto = z.infer<typeof BankCheckRevealSchema>;
