// apps/web-storefront/src/app/(platform)/unsubscribe/page.tsx · PC-56 NOTIFY-1c (founder D-11) · THE ONE-CLICK UNSUBSCRIBE LANDING PAGE.
// A promotional email's link lands here (en / hi / gu through `?lang=`, the middleware's cookie). PUBLIC, dynamic, noindex, no referrer.
//   GET  → the API's preview (writes NOTHING — a mail scanner that follows the link unsubscribes nobody) → "Stop promotional emails?" + one button
//   POST → (the button, a server action) the act → "You will not get promotional emails" + UNDO
//   a refused token → "this link has expired / is not valid" with a link to the preferences page (sign in to manage notifications).
// Transactional notices (your own money, orders and account) are never affected — the page says so.
import type { Metadata } from 'next';
import Link from 'next/link';
import type { UnsubscribeView } from '@krishalaya/sdk-js';
import { getTranslator } from '../../../lib/i18n';
import { publicClient } from '../../../lib/api-client';
import { readOneOf, readToken, unsubscribeFailureOf, UNSUBSCRIBE_DONE, UNSUBSCRIBE_FAILURES, type UnsubscribeFailure } from '../../../features/notify1c/unsubscribe';
import { unsubscribeAction, undoUnsubscribeAction } from './actions';

export const dynamic = 'force-dynamic';
type SP = Record<string, string | string[] | undefined>;

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslator()).t('notify1c.unsub.title'), robots: { index: false, follow: false }, referrer: 'no-referrer' };
}

export default async function Page(props: { searchParams: Promise<SP> }) {
  const sp = await props.searchParams;
  const t = await getTranslator();
  const token = readToken(sp.t);
  const done = readOneOf(sp.done, UNSUBSCRIBE_DONE);
  let failure: UnsubscribeFailure | null = readOneOf(sp.failure, UNSUBSCRIBE_FAILURES);
  let view: UnsubscribeView | null = null;
  if (!token) failure = failure ?? 'invalid';
  else if (!failure) {
    try { view = await publicClient().notifications.unsubscribePreview(token); } catch (e) { failure = unsubscribeFailureOf(e); }
  }
  const state = failure ? `failure-${failure}` : done ?? (view?.unsubscribed ? 'unsubscribed' : 'confirm');
  const manage = <Link href="/account/preferences" className="kv-btn--link" data-kv-manage>{t.t('notify1c.unsub.manage')}</Link>;

  return (
    <section className="kv-unsub" data-kv-screen="unsubscribe" data-kv-state={state}>
      <h1>{t.t('notify1c.unsub.title')}</h1>
      {failure ? (
        <div className="kv-state kv-state--error" role="alert" data-kv-failure={failure}>
          <p>{t.t(`notify1c.unsub.failure.${failure}`)}</p>
          {failure === 'server' && token && <a href={`/unsubscribe?t=${encodeURIComponent(token)}`} className="kv-btn" data-kv-retry>{t.t('home.retry')}</a>}
          {manage}
        </div>
      ) : (view?.unsubscribed || done === 'unsubscribed') && done !== 'resubscribed' ? (
        <>
          <p role="status" data-kv-ok="unsubscribed">{t.t('notify1c.unsub.done')}</p>
          <p className="kv-detail__muted">{t.t('notify1c.unsub.transactionalStill')}</p>
          <form action={undoUnsubscribeAction}>
            <input type="hidden" name="t" value={token ?? ''} />
            <button type="submit" className="kv-btn" data-kv-undo>{t.t('notify1c.unsub.undo')}</button>
          </form>
          {manage}
        </>
      ) : (
        <>
          {done === 'resubscribed' && <p role="status" data-kv-ok="resubscribed">{t.t('notify1c.unsub.resubscribed')}</p>}
          <p>{t.t('notify1c.unsub.confirm')}</p>
          <p className="kv-detail__muted">{t.t('notify1c.unsub.transactionalStill')}</p>
          <form action={unsubscribeAction}>
            <input type="hidden" name="t" value={token ?? ''} />
            <button type="submit" className="kv-btn" data-kv-unsubscribe>{t.t('notify1c.unsub.button')}</button>
          </form>
          {manage}
        </>
      )}
    </section>
  );
}
