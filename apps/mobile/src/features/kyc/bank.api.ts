// apps/mobile/src/features/kyc/bank.api.ts · bank-account (payout destination) data layer. Lists the caller's
// tokenised accounts (read, degrade) and adds one (idempotent). An account stores a SERVER-derived vault ref
// + last-4/IFSC only — the app never sends a vault reference (KYC-1a E-6: the server refuses one).
//
// Two add paths: a UPI destination via addBank() (UPI ID only), and a FULL
// bank account via addFullBank() (P1-16) — the raw account number + IFSC are sent ONCE and the SERVER tokenises
// them at the gateway, persisting only the vault ref + last-4 (raw number never stored/logged on device or server).
import type { BankAccount } from '@krishalaya/sdk-js/mobile';
import { apiClient } from '../../core/api/client';
import { newId } from '../../core/util/ids';

export async function listBanks(): Promise<BankAccount[]> {
  try { return await apiClient().bankAccounts.list(); }
  catch { return []; }
}

/** Add a UPI payout destination by its UPI ID (the server derives the reference). Idempotent (Law 3). */
export async function addBank(input: { accountKind: 'upi'; upiId: string; holderName?: string; isPrimary?: boolean }): Promise<BankAccount> {
  return apiClient().bankAccounts.add(input, newId());
}

/** P1-16 · add a FULL bank account: the server tokenises the raw account number + IFSC at the gateway and stores
 * only the vault ref + last-4. The raw number leaves the device once over TLS and is never persisted. Idempotent. */
export async function addFullBank(input: { accountNumber: string; ifsc: string; holderName: string; isPrimary?: boolean }): Promise<{ id: string }> {
  return apiClient().bankAccounts.addFull(input, newId());
}
