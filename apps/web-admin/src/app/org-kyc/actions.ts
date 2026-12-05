'use server';
// apps/web-admin/src/app/org-kyc/actions.ts · the platform's organisation KYC desk (PC-56 KYC-1c, founder D-10).
// admin-api re-authorises every one: tenant.manage, step-up, a reason, maker ≠ checker on approve, the evidence opened first. A refusal
// comes back BY NAME (features/org-kyc refusalOf) — "a second operator must approve" is not "you lack access".
import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import { requireAdmin } from '../../lib/admin-auth';
import { adminPost, AdminApiError } from '../../lib/admin-client';
import { refusalOf } from '../../features/org-kyc/org-kyc';

const enc = encodeURIComponent;
const str = (fd: FormData, k: string) => String(fd.get(k) ?? '').trim();
const refusal = (e: unknown) => e instanceof AdminApiError ? refusalOf(e.status, e.details as { code?: string; refusal?: string } | undefined) : 'GENERIC';

/** Open the scan. The signed link lives 120 seconds and is handed straight to the browser — never stored, never logged here. */
export async function revealAction(fd: FormData): Promise<void> {
  await requireAdmin();
  const id = str(fd, 'id'); const reason = str(fd, 'reason'); const back = `/org-kyc/${enc(id)}`;
  if (reason.length < 20) redirect(`${back}?error=REASON`);
  let url = '';
  try { url = (await adminPost<{ url: string }>(`org-kyc/${enc(id)}/reveal`, { body: { reason } })).data.url; }
  catch (e) { redirect(`${back}?error=${refusal(e)}`); }
  revalidatePath(back);
  redirect(url);
}

export async function requestAction(fd: FormData): Promise<void> {
  await requireAdmin();
  const id = str(fd, 'id'); const act = str(fd, 'act'); const reasonCode = str(fd, 'reasonCode'); const note = str(fd, 'note');
  const back = `/org-kyc/${enc(id)}`;
  if (act !== 'verify' && act !== 'reject') redirect(`${back}?error=GENERIC`);
  if (act === 'reject' && !reasonCode) redirect(`${back}?error=REASON`);
  try {
    await adminPost(`org-kyc/${enc(id)}/request`, { body: { act, ...(act === 'reject' ? { reasonCode } : {}), ...(note ? { note } : {}) } });
  } catch (e) { redirect(`${back}?error=${refusal(e)}`); }
  revalidatePath(back); revalidatePath('/org-kyc');
  redirect(`${back}?ok=requested`);
}

export async function approveAction(fd: FormData): Promise<void> {
  await requireAdmin();
  const id = str(fd, 'id'); const reason = str(fd, 'reason'); const back = `/org-kyc/${enc(id)}`;
  if (reason.length < 3) redirect(`${back}?error=REASON`);
  try { await adminPost(`org-kyc/${enc(id)}/approve`, { body: { reason } }); }
  catch (e) { redirect(`${back}?error=${refusal(e)}`); }
  revalidatePath(back); revalidatePath('/org-kyc');
  redirect(`${back}?ok=approved`);
}

export async function cancelAction(fd: FormData): Promise<void> {
  await requireAdmin();
  const id = str(fd, 'id'); const reason = str(fd, 'reason'); const back = `/org-kyc/${enc(id)}`;
  if (reason.length < 3) redirect(`${back}?error=REASON`);
  try { await adminPost(`org-kyc/${enc(id)}/cancel`, { body: { reason } }); }
  catch (e) { redirect(`${back}?error=${refusal(e)}`); }
  revalidatePath(back); revalidatePath('/org-kyc');
  redirect(`${back}?ok=cancelled`);
}
