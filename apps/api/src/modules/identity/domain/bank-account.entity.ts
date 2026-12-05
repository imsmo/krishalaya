// modules/identity/domain/bank-account.entity.ts · tokenised payout destination.
// The full account number / VPA is NEVER stored — only last4 + the gateway fund-account
// token (vault_ref). `penny_verified_at` + `penny_name_result` gate every payout (kv_bank_account_verified, 0255): PC-56 KYC-1b's ₹1 check
// (RazorpayX Fund Account Validation — services/bank-validation.service.ts) is their ONLY writer, and only when our name rule passed or a
// second person approved a mismatch.
//
// PC-56 KYC-1a (E-6) · the vault reference is ALWAYS the server's own: a bank account's is the gateway fund-account id the server's
// tokenise call returned; a UPI destination's is derived by the server from the VPA (`upiVaultRef`). A client never supplies one.
import { DomainError } from '../../../shared/errors/app-error';
export interface BankAccountProps {
  id: string; userId: string | null; tenantId: string | null;
  accountKind: 'bank' | 'upi'; upiId: string | null; accountLast4: string | null;
  ifsc: string | null; holderName: string | null; vaultRef: string;
  pennyVerifiedAt: Date | null; isPrimary: boolean;
  /** PC-56 KYC-1b: match | mismatch | manual_approved | manual_rejected | null (never checked). */
  pennyNameResult?: string | null;
}
export class BankAccount {
  private constructor(private props: BankAccountProps) {}
  static create(input: Omit<BankAccountProps, 'pennyVerifiedAt' | 'isPrimary' | 'pennyNameResult'> & { isPrimary?: boolean }): BankAccount {
    if (!input.vaultRef) throw new DomainError('BANK_INVALID', 'vault_ref (tokenised account) is required', 422);
    if (input.accountKind === 'upi' && !input.upiId) throw new DomainError('BANK_INVALID', 'upi_id required for UPI', 422);
    if (input.accountKind === 'bank' && (!input.ifsc || !/^[A-Z]{4}0[A-Z0-9]{6}$/.test(input.ifsc)))
      throw new DomainError('BANK_INVALID', 'valid IFSC required for bank account', 422);
    return new BankAccount({ ...input, pennyVerifiedAt: null, isPrimary: input.isPrimary ?? false, pennyNameResult: null });
  }
  static rehydrate(p: BankAccountProps): BankAccount { return new BankAccount(p); }
  get id() { return this.props.id; }
  toProps(): Readonly<BankAccountProps> { return Object.freeze({ ...this.props }); }
  toPublic() {
    const p = this.props;
    return { id: p.id, kind: p.accountKind, upiId: p.upiId, last4: p.accountLast4, ifsc: p.ifsc,
      holderName: p.holderName, verified: this.isPayable(), isPrimary: p.isPrimary };
  }
  /** E-4 · the same rule as kv_bank_account_verified (0255): the ₹1 check landed AND the name rule passed (or a second person approved). */
  isPayable(): boolean { const p = this.props; return !!p.pennyVerifiedAt && (p.pennyNameResult === 'match' || p.pennyNameResult === 'manual_approved'); }
}

/** PC-56 KYC-1a (E-6) · a UPI ID the server accepts (the app's own check, mirrored). A VPA is a public payment address, not a secret. */
export const UPI_ID_RE = /^[a-zA-Z0-9.\-_]{2,256}@[a-zA-Z][a-zA-Z0-9.\-_]{1,63}$/;
/** The server's own reference for a UPI destination — derived from the VPA, never sent by a client. NOT a gateway token: a UPI
 *  destination is unverified until KYC-1b's VPA validation, and the payout path's `penny_verified_at` gate keeps it unpaid until then. */
export function upiVaultRef(upiId: string): string { return `upi:${upiId.trim().toLowerCase()}`; }
