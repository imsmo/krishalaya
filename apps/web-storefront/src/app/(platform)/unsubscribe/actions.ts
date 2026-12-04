'use server';
// apps/web-storefront/src/app/(platform)/unsubscribe/actions.ts · PC-56 NOTIFY-1c (founder D-11) · the landing page's two acts. PUBLIC: the
// signed token from the person's own email is the credential (the API verifies it, constant-time; replay-safe — a second press changes nothing).
import { redirect } from 'next/navigation';
import { publicClient } from '../../../lib/api-client';
import { readToken, unsubscribeFailureOf, unsubscribeHref, type UnsubscribeFailure } from '../../../features/notify1c/unsubscribe';

export async function unsubscribeAction(form: FormData): Promise<void> {
  const t = readToken(String(form.get('t') ?? ''));
  if (!t) redirect(unsubscribeHref(null, { failure: 'invalid' }));
  let failure: UnsubscribeFailure | null = null;
  try { await publicClient().notifications.unsubscribe(t); } catch (e) { failure = unsubscribeFailureOf(e); }
  redirect(unsubscribeHref(t, failure ? { failure } : { done: 'unsubscribed' }));
}

export async function undoUnsubscribeAction(form: FormData): Promise<void> {
  const t = readToken(String(form.get('t') ?? ''));
  if (!t) redirect(unsubscribeHref(null, { failure: 'invalid' }));
  let failure: UnsubscribeFailure | null = null;
  try { await publicClient().notifications.unsubscribeUndo(t); } catch (e) { failure = unsubscribeFailureOf(e); }
  redirect(unsubscribeHref(t, failure ? { failure } : { done: 'resubscribed' }));
}
