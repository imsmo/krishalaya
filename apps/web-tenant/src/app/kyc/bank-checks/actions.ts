'use server';
// apps/web-tenant/src/app/kyc/bank-checks/actions.ts · PC-56 FOLLOW-1e (F-13) · the bank-check desk's two acts.
// • reveal: answers the registered name IN THE RESPONSE BODY (the client component keeps it in state) — never a redirect, never a URL.
// • approve / reject: a no-JavaScript form; the key is the one the page minted at render; the note (≥ 20) never travels into a URL.
// The words are judged here first (the same floor as the API's DTO and domain) so a short note costs no call; the API judges again.
import { randomUUID } from 'node:crypto';
import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import { SdkError } from '@krishalaya/sdk-js';
import { tenantClient } from '../../../lib/api-client';
import { requireSession } from '../../../lib/session';
import { isIdemKey } from '../../../features/swc/console';
import { BANK_CHECKS_HREF, bankCodesFrom, decisionHref, isBankDecision, isCheckId, wordsLongEnough, type BankRevealResult } from '../../../features/kyc/bank-checks';

export async function revealBankCheckAction(id: string, reason: string): Promise<BankRevealResult> {
  await requireSession(BANK_CHECKS_HREF);
  if (!isCheckId(id)) return { ok: false, codes: ['NOT_FOUND'] };
  if (!wordsLongEnough(reason)) return { ok: false, codes: ['WORDS_TOO_SHORT'] };
  try {
    const r = await tenantClient().kycDesk.bankChecks.reveal(id, { reason: String(reason).trim() });
    return { ok: true, registeredName: r.registeredName, score: r.nameMatchScore };
  } catch (e) {
    const err = e instanceof SdkError ? e : null;
    return { ok: false, codes: bankCodesFrom(err?.code, err?.status, err?.details) };
  }
}

export async function decideBankCheckAction(formData: FormData): Promise<void> {
  await requireSession(BANK_CHECKS_HREF);
  const id = String(formData.get('id') ?? '');
  const decision = String(formData.get('decision') ?? '');
  const note = String(formData.get('note') ?? '');
  const k = String(formData.get('idempotencyKey') ?? '');
  if (!isCheckId(id) || !isBankDecision(decision)) redirect(decisionHref({ codes: ['NOT_FOUND'] }));
  if (!wordsLongEnough(note)) redirect(decisionHref({ codes: ['WORDS_TOO_SHORT'] }));
  let failed: string[] | null = null;
  try {
    const desk = tenantClient().kycDesk.bankChecks;
    const key = isIdemKey(k) ? k : randomUUID();
    if (decision === 'approve') await desk.approve(id, { note: note.trim() }, key);
    else await desk.reject(id, { note: note.trim() }, key);
  } catch (e) {
    const err = e instanceof SdkError ? e : null;
    failed = bankCodesFrom(err?.code, err?.status, err?.details);
  }
  if (failed) redirect(decisionHref({ codes: failed }));
  revalidatePath(BANK_CHECKS_HREF);
  redirect(decisionHref({ done: decision as 'approve' | 'reject' }));
}
