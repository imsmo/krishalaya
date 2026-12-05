// apps/web-tenant/src/features/payouts/form.ts · PURE validation/assembly for the payouts page. No framework, no
// I/O → unit-tested. Money is parsed float-free from a major-unit string to a bigint minor-unit STRING (Law 2).
// PC-56 KYC-1a (E-6): the console adds a UPI destination by its UPI ID ONLY. It never sends a vault reference — the
// server refuses one (BANK_VAULT_REF_FROM_CLIENT) and derives its own; a bank account is added through the server's
// tokenise path (the app), never here. Raw account numbers never pass through the console.
import { parseMajorToMinor } from '../listings/form';
import type { BankAccount } from '@krishalaya/sdk-js';

export type PayoutResult =
  | { ok: true; value: { amountMinor: string; bankAccountId: string; currencyCode: string } }
  | { ok: false; error: 'amount' | 'account' };

/** Validate + assemble a payout-request payload (amount in major units → minor string; a chosen bank account). */
export function buildPayoutRequest(raw: { amountMajor?: string; bankAccountId?: string }): PayoutResult {
  const bankAccountId = (raw.bankAccountId ?? '').trim();
  if (!bankAccountId) return { ok: false, error: 'account' };
  const amountMinor = parseMajorToMinor(raw.amountMajor);
  if (amountMinor === undefined || amountMinor === '0') return { ok: false, error: 'amount' };
  return { ok: true, value: { amountMinor, bankAccountId, currencyCode: 'INR' } };
}

export interface BankAddInput {
  accountKind: 'upi'; upiId: string; holderName?: string; isPrimary?: boolean;
}
export type BankResult = { ok: true; value: BankAddInput } | { ok: false; error: 'upi' };

/** Validate + assemble a UPI destination add (KYC-1a E-6): a well-formed UPI ID; NO vault reference ever leaves the console. */
export function buildBankAccount(raw: { upiId?: string; holderName?: string; isPrimary?: string }): BankResult {
  const holderName = (raw.holderName ?? '').trim() || undefined;
  const isPrimary = raw.isPrimary === 'on' || raw.isPrimary === 'true';
  const upiId = (raw.upiId ?? '').trim();
  if (!/^[\w.\-]{2,}@[\w.\-]{2,}$/.test(upiId)) return { ok: false, error: 'upi' };
  return { ok: true, value: { accountKind: 'upi', upiId, holderName, isPrimary } };
}

/** PC-56 FOLLOW-1a · the server's typed withdrawal refusal → this page's error key. `BANK_ACCOUNT_NOT_VERIFIED` (409) means the
 *  destination has not passed its ₹1 check (and a UPI ID cannot pass one yet — D-2): nothing was taken from the wallet. Every
 *  other code keeps its old path (the generic sentence for PAYOUT_FAILED; any other server code as it was). */
export function payoutErrorParam(code: string | null | undefined): string {
  if (code === 'BANK_ACCOUNT_NOT_VERIFIED') return 'bank_unverified';
  if (!code || code === 'PAYOUT_FAILED') return 'payout';
  return code;
}

/** Human label for a tokenised destination (masked — only the last 4 / VPA, never a full number). */
export function bankLabel(a: BankAccount): string {
  if (a.accountKind === 'upi') return a.upiId ?? 'UPI';
  return a.accountLast4 ? `••••${a.accountLast4}${a.ifsc ? ` · ${a.ifsc}` : ''}` : (a.ifsc ?? 'Bank');
}
