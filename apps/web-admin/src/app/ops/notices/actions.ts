'use server';
// apps/web-admin/src/app/ops/notices/actions.ts · PC-56 FOLLOW-2b — acknowledge ONE ops notice (any kind). admin-api re-authorises it:
// ops.notices.manage + step-up + a reason, one audit row; a second acknowledge comes back BY NAME (features/ops-notices refusalOf).
import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import { requireAdmin } from '../../../lib/admin-auth';
import { adminPost, AdminApiError } from '../../../lib/admin-client';
import { reasonOk, refusalOf } from '../../../features/ops-notices/ops-notices';

const BACK = '/ops/notices';
const str = (fd: FormData, k: string) => String(fd.get(k) ?? '').trim();

export async function acknowledgeNoticeAction(fd: FormData): Promise<void> {
  await requireAdmin();
  const id = str(fd, 'id'); const reason = str(fd, 'reason');
  if (!id) redirect(`${BACK}?error=NOT_FOUND`);
  if (!reasonOk(reason)) redirect(`${BACK}?error=REASON`);
  try { await adminPost(`ops-notices/${encodeURIComponent(id)}/acknowledge`, { body: { reason } }); }
  catch (e) { redirect(`${BACK}?error=${e instanceof AdminApiError ? refusalOf(e.status, e.details as { code?: string } | undefined) : 'GENERIC'}`); }
  revalidatePath(BACK);
  redirect(`${BACK}?ok=acknowledged`);
}
