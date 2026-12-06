'use server';
// apps/web-admin/src/app/recon/payouts/actions.ts · the money door's write path (PC-56 ADMIN-6b).
//
// THESE ARE THE ONLY MUTATIONS IN THIS CONSOLE THAT SEND MONEY TO A THIRD PARTY. Each is re-authorised SERVER-SIDE by
// admin-api: the owner permission `payouts.approve`, a FIDO2 hardware key, and step-up re-auth freshness. Nothing here
// is trusted — this file's job is to carry an intent and an id, and to route the operator to a page that tells them the
// truth about what happened.
//
// NO MONEY FIELD AND NO PREFLIGHT VERDICT IS SENT: the preflight is re-computed server-side. (PC-56 FOLLOW-12: the approve and
// return actions are gone — see below.)
//
// 'use server' modules export ONLY async functions; the pure validation lives in features/payouts/payouts.ts.
import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import { requireAdmin } from '../../../lib/admin-auth';
import { adminPost, AdminApiError } from '../../../lib/admin-client';
import { refusalKey } from '../../../features/payouts/payouts';

/** Map an API failure to a key the page can render — the NAMED refusal first (`refusalKey`, PC-56 FOLLOW-12), then the status. */
function errorKey(e: unknown): string {
  if (e instanceof AdminApiError) return refusalKey(e.code, e.status);
  return 'generic';
}

/* PC-56 FOLLOW-12: approveBatchAction and returnBatchAction are REMOVED. The platform console follows the batch state machine and
 * has no lawful approve or return (admin-api answers each with a named refusal), so the page draws neither control and nothing
 * here can send one. */

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function preflightBatchAction(formData: FormData): Promise<void> {
  await requireAdmin();
  const id = String(formData.get('id') ?? '').trim();
  // FOLLOW-12: every batch read or write names its tenant (admin-api sets it inside the transaction; RLS does the rest).
  const tenantId = String(formData.get('tenantId') ?? '').trim();
  if (!id || !UUID_RE.test(tenantId)) redirect('/recon/payouts');
  const back = `/recon/payouts/${encodeURIComponent(id)}?tenantId=${encodeURIComponent(tenantId)}`;
  try {
    await adminPost(`payouts/batches/${encodeURIComponent(id)}/preflight`, { body: {}, query: { tenantId } });
  } catch (e) {
    redirect(`${back}&error=${errorKey(e)}`);
  }
  revalidatePath(`/recon/payouts/${id}`);
  redirect(`${back}&ok=preflight`);
}

/** W062's "Run settlement cycle".
 *
 *  RECORDS A REQUEST; DOES NOT GENERATE STATEMENTS. The `?ok=` the operator lands on says exactly that, because the
 *  statements appear as the settlement worker generates them — and a success message reading "cycle complete" would be
 *  the fourth status-claiming-an-act-nobody-performed on this platform, in the wave that exists to remove the third.
 */
export async function requestCycleAction(formData: FormData): Promise<void> {
  await requireAdmin();
  const periodStart = String(formData.get('periodStart') ?? '').trim();
  const periodEnd = String(formData.get('periodEnd') ?? '').trim();
  const back = periodEnd ? `/recon/settlements?cycle=${encodeURIComponent(periodEnd)}` : '/recon/settlements';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(periodStart) || !/^\d{4}-\d{2}-\d{2}$/.test(periodEnd)) {
    redirect(`${back}&error=date`.replace('settlements&', 'settlements?'));
  }
  try {
    await adminPost('payouts/settlement/cycles', { body: { periodStart, periodEnd } });
  } catch (e) {
    redirect(`/recon/settlements?cycle=${encodeURIComponent(periodEnd)}&error=${errorKey(e)}`);
  }
  revalidatePath('/recon/settlements');
  redirect(`/recon/settlements?cycle=${encodeURIComponent(periodEnd)}&ok=cycleRequested`);
}
