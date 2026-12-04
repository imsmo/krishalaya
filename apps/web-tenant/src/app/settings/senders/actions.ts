'use server';
// apps/web-tenant/src/app/settings/senders/actions.ts · PC-56 NOTIFY-1c (founder D-12) · register a sender and "Check now". The API judges
// everything (tenant.settings, the flag, the form, the state machine); a refusal comes back to the page by name.
import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import { tenantClient } from '../../../lib/api-client';
import { requireSession } from '../../../lib/session';
import { senderFailureOf, senderKeyFor } from '../../../features/settings/senders';

const back = (q: Record<string, string>) => `/settings/senders?${new URLSearchParams(q).toString()}`;

export async function registerSenderAction(form: FormData): Promise<void> {
  await requireSession('/settings/senders');
  const channel = String(form.get('channel') ?? '') === 'sms' ? 'sms' : 'email';
  const input = channel === 'email'
    ? { channel, displayName: String(form.get('displayName') ?? ''), fromDomain: String(form.get('fromDomain') ?? ''), fromLocalPart: String(form.get('fromLocalPart') ?? '') || undefined }
    : { channel, displayName: String(form.get('displayName') ?? ''), smsHeader: String(form.get('smsHeader') ?? '') };
  let to = back({ ok: 'registered' });
  try { await tenantClient().notifications.registerSender(input as never, senderKeyFor(input)); }
  catch (e) { const f = senderFailureOf(e); to = back({ failure: f.failure, codes: f.codes.join(',') }); }
  revalidatePath('/settings/senders');
  redirect(to);
}

export async function refreshSenderAction(form: FormData): Promise<void> {
  await requireSession('/settings/senders');
  const id = String(form.get('id') ?? '');
  let to = back({ ok: 'checked' });
  if (!/^[0-9a-f-]{36}$/i.test(id)) redirect(back({ failure: 'server' }));
  try { await tenantClient().notifications.refreshSender(id); }
  catch (e) { to = back({ failure: senderFailureOf(e).failure }); }
  revalidatePath('/settings/senders');
  redirect(to);
}
