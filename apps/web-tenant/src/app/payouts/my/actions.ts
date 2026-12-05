'use server';
// apps/web-tenant/src/app/payouts/my/actions.ts (moved from /payouts by PC-56 TENANT-4b — see the page header) · the tenant's money-OUT mutations. The only place the authed
// tenantClient() writes for the payouts path. Two Server Actions:
//   - requestPayoutAction: payouts.request({ amountMinor, bankAccountId }, Idempotency-Key) — a withdrawal from
//     the wallet to a tokenised destination. The Idempotency-Key (Law 3) means a double-submit can't double-pay.
//     Money is parsed float-free (Law 2). The API enforces balance + destination ownership server-side.
//   - addBankAccountAction: bankAccounts.add({ accountKind:'upi', upiId, … }, Idempotency-Key). PC-56 KYC-1a (E-6): no
//     vault reference is sent — the server derives its own; a bank account goes through the server's tokenise path.
// 'use server' modules export ONLY async functions — validation/types live in features/payouts/form.ts.
import { randomUUID } from 'node:crypto';
import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import { tenantClient } from '../../../lib/api-client';
import { requireSession } from '../../../lib/session';
import { buildPayoutRequest, buildBankAccount, payoutErrorParam } from '../../../features/payouts/form';
import { SdkError } from '@krishalaya/sdk-js';

function back(qs: string): never { redirect(`/payouts/my?${qs}`); }

export async function requestPayoutAction(formData: FormData): Promise<void> {
  await requireSession('/payouts/my');
  const built = buildPayoutRequest({ amountMajor: String(formData.get('amountMajor') ?? ''), bankAccountId: String(formData.get('bankAccountId') ?? '') });
  if (!built.ok) back(`error=${built.error}`);
  try {
    await tenantClient().payouts.request(built.value, randomUUID());
  } catch (e) {
    const code = e instanceof SdkError ? (e.code || 'PAYOUT_FAILED') : 'PAYOUT_FAILED';
    back(`error=${encodeURIComponent(payoutErrorParam(code))}`);   // FOLLOW-1a: BANK_ACCOUNT_NOT_VERIFIED → a plain sentence
  }
  revalidatePath('/payouts/my');
  back('ok=requested');
}

export async function addBankAccountAction(formData: FormData): Promise<void> {
  await requireSession('/payouts/my');
  const built = buildBankAccount({
    upiId: String(formData.get('upiId') ?? ''),
    holderName: String(formData.get('holderName') ?? ''),
    isPrimary: String(formData.get('isPrimary') ?? ''),
  });
  if (!built.ok) back(`error=bank_${built.error}`);
  try {
    await tenantClient().bankAccounts.add(built.value, randomUUID());
  } catch (e) {
    const code = e instanceof SdkError ? (e.code || 'BANK_FAILED') : 'BANK_FAILED';
    back(`error=${encodeURIComponent(code === 'BANK_FAILED' ? 'bank_failed' : code)}`);
  }
  revalidatePath('/payouts/my');
  back('ok=bank_added');
}
