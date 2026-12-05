// apps/web-tenant/src/app/settings/senders/page.tsx · PC-56 NOTIFY-1c (founder D-12) · "Your own sender": the cooperative's own email domain
// or SMS header for its notices. Server-first, requireSession-gated, tenant.settings, noindex, every string via i18n.
//   • the whole surface is behind `tenant_own_sender` (OFF by default): while it is off the API answers 404 and this page says so;
//   • EMAIL — register the domain → the DNS (DKIM CNAME) records to publish → "Check now" → verified;
//   • SMS — register the DLT header → it waits for the platform's operators to verify it (two people);
//   • only a VERIFIED sender is used, and only while the flag is on; a sender the platform disabled says so — notices go from the platform's
//     own sender meanwhile (nothing is ever held back).
import type { Metadata } from 'next';
import Link from 'next/link';
import type { TenantSenderList } from '@krishalaya/sdk-js';
import { requireSession } from '../../../lib/session';
import { tenantClient } from '../../../lib/api-client';
import { tenantHasPerm } from '../../../lib/auth';
import { getTranslator } from '../../../lib/i18n';
import { readOneOf, refusalKey, senderFailureOf, statusKey, SENDER_FAILURES, type SenderFailure } from '../../../features/settings/senders';
import { refreshSenderAction, registerSenderAction } from './actions';

export const dynamic = 'force-dynamic';
type SP = Record<string, string | string[] | undefined>;

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslator()).t('senders.title'), robots: { index: false, follow: false } };
}

export default async function SendersPage(props: { searchParams: Promise<SP> }) {
  const sp = await props.searchParams;
  await requireSession('/settings/senders');
  const t = await getTranslator();
  if (!await tenantHasPerm('tenant.settings')) {
    return (<section><h1>{t.t('senders.title')}</h1><p className="kv-empty" role="status">{t.t('senders.restricted')}</p></section>);
  }
  let list: TenantSenderList | null = null;
  let loadFailure: SenderFailure | null = null;
  try { list = await tenantClient().notifications.senders(); } catch (e) { loadFailure = senderFailureOf(e).failure; }
  const failure = readOneOf(sp.failure, SENDER_FAILURES);
  const codes = String(Array.isArray(sp.codes) ? sp.codes[0] : sp.codes ?? '').split(',').filter(Boolean).slice(0, 8);
  const ok = readOneOf(sp.ok, ['registered', 'checked'] as const);

  const head = (
    <>
      <p className="kv-muted"><Link href="/settings">{t.t('settings.title')}</Link></p>
      <h1>{t.t('senders.title')}</h1>
      <p className="kv-muted">{t.t('senders.lede')}</p>
    </>
  );
  if (loadFailure === 'off') {
    return (<section data-kv-screen="senders" data-kv-state="off">{head}<p className="kv-empty" role="status">{t.t('senders.off')}</p></section>);
  }
  if (!list) {
    return (<section data-kv-screen="senders" data-kv-state="error">{head}<p className="kv-error" role="alert">{t.t('senders.loadError')}</p></section>);
  }
  const live = (ch: string) => list!.senders.some((s) => s.channel === ch && (s.status === 'pending' || s.status === 'verified'));

  return (
    <section data-kv-screen="senders" data-kv-state="ready">
      {head}
      {ok && <p className="kv-success" role="status" data-kv-ok={ok}>{t.t(`senders.ok.${ok}`)}</p>}
      {failure && (
        <div className="kv-error" role="alert" data-kv-failure={failure}>
          <p>{t.t(`senders.failure.${failure}`)}</p>
          {codes.length > 0 && <ul>{codes.map((c) => <li key={c} data-kv-refusal={c}>{t.t(refusalKey(c))}</li>)}</ul>}
        </div>
      )}

      <h2>{t.t('senders.current')}</h2>
      {list.senders.length === 0 ? <p className="kv-empty">{t.t('senders.none')}</p> : (
        <ul className="kv-list">
          {list.senders.map((s) => (
            <li key={s.id} data-kv-sender={s.id} data-kv-status={s.status} data-kv-channel={s.channel}>
              <strong>{s.displayName}</strong> · {s.channel === 'email' ? <code>{s.fromAddress ?? s.fromDomain}</code> : <code>{s.smsHeader}</code>} · {t.t(statusKey(s.status))}
              {s.status === 'verified' && <p className="kv-muted">{t.t('senders.usedWhenOn')}</p>}
              {s.status === 'disabled' && <p className="kv-muted" data-kv-disabled>{t.t('senders.disabledByPlatform')}</p>}
              {s.channel === 'sms' && s.status === 'pending' && <p className="kv-muted">{t.t('senders.smsWaits')}</p>}
              {s.channel === 'email' && s.status !== 'disabled' && s.status !== 'verified' && s.dnsRecords.length > 0 && (
                <>
                  <p>{t.t('senders.dnsIntro')}</p>
                  <table className="kv-table">
                    <thead><tr><th scope="col">{t.t('senders.dns.type')}</th><th scope="col">{t.t('senders.dns.name')}</th><th scope="col">{t.t('senders.dns.value')}</th></tr></thead>
                    <tbody>{s.dnsRecords.map((r) => <tr key={r.name}><td>{r.type}</td><td><code>{r.name}</code></td><td><code>{r.value}</code></td></tr>)}</tbody>
                  </table>
                </>
              )}
              {s.channel === 'email' && (s.status === 'pending' || s.status === 'failed') && list!.emailVerificationAvailable && (
                <form action={refreshSenderAction}><input type="hidden" name="id" value={s.id} /><button type="submit" className="kv-btn" data-kv-check>{t.t('senders.checkNow')}</button></form>
              )}
            </li>
          ))}
        </ul>
      )}

      {!live('email') && (
        <form action={registerSenderAction} className="kv-form" data-kv-form="email">
          <h2>{t.t('senders.email.title')}</h2>
          <input type="hidden" name="channel" value="email" />
          <label className="kv-form__label" htmlFor="se-name">{t.t('senders.field.displayName')}</label>
          <input id="se-name" name="displayName" className="kv-field__input" required minLength={2} maxLength={120} />
          <label className="kv-form__label" htmlFor="se-domain">{t.t('senders.field.domain')}</label>
          <input id="se-domain" name="fromDomain" className="kv-field__input" required maxLength={253} dir="ltr" />
          <label className="kv-form__label" htmlFor="se-local">{t.t('senders.field.localPart')}</label>
          <input id="se-local" name="fromLocalPart" className="kv-field__input" maxLength={64} dir="ltr" placeholder={t.t('senders.field.localPartPlaceholder')} />
          <button type="submit" className="kv-btn kv-btn--primary">{t.t('senders.register')}</button>
        </form>
      )}
      {!live('sms') && (
        <form action={registerSenderAction} className="kv-form" data-kv-form="sms">
          <h2>{t.t('senders.sms.title')}</h2>
          <input type="hidden" name="channel" value="sms" />
          <label className="kv-form__label" htmlFor="ss-name">{t.t('senders.field.displayName')}</label>
          <input id="ss-name" name="displayName" className="kv-field__input" required minLength={2} maxLength={120} />
          <label className="kv-form__label" htmlFor="ss-header">{t.t('senders.field.smsHeader')}</label>
          <input id="ss-header" name="smsHeader" className="kv-field__input" required pattern="[A-Za-z]{6}" maxLength={6} dir="ltr" />
          <p className="kv-muted">{t.t('senders.sms.hint')}</p>
          <button type="submit" className="kv-btn kv-btn--primary">{t.t('senders.register')}</button>
        </form>
      )}
    </section>
  );
}
