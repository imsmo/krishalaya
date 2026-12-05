import { z } from 'zod';
// PC-56 KYC-1a (E-6): this route adds a UPI destination only (`accountKind: 'upi'` + `upiId`); the server derives its own reference.
// A bank account goes through POST /v1/bank-accounts/tokenise (the server's tokenisation). A client-supplied `vaultRef` is refused.
export const CreateBankAccountSchema = z.object({
  accountKind: z.enum(['bank','upi']),
  upiId: z.string().max(100).optional(),
  accountLast4: z.string().regex(/^\d{4}$/).optional(),
  ifsc: z.string().regex(/^[A-Z]{4}0[A-Z0-9]{6}$/).optional(),
  holderName: z.string().max(200).optional(),
  // PC-56 KYC-1a (E-6): kept in the schema ONLY so a client that still sends one is refused BY NAME (BANK_VAULT_REF_FROM_CLIENT) rather
  // than by a generic validation error — the server never stores a vault reference a client supplies.
  vaultRef: z.string().max(200).optional(),
  isPrimary: z.boolean().prefault(false),
}).strict();
export type CreateBankAccountDto = z.infer<typeof CreateBankAccountSchema>;
