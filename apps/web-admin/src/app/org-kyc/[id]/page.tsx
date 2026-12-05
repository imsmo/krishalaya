// apps/web-admin/src/app/org-kyc/[id]/page.tsx · one organisation document on the platform's desk (PC-56 KYC-1c, founder D-10).
// Open the scan (recorded, with a reason) → operator A requests verify / reject → a DIFFERENT operator B, having opened it too, approves.
// The page offers only what the server would allow (features/org-kyc offeredActs); a refusal is printed by name.
import type { Metadata } from 'next';
import Link from 'next/link';
import { adminUserId, requireAdmin } from '../../../lib/admin-auth';
import { adminGet, AdminApiError } from '../../../lib/admin-client';
import { getTranslator } from '../../../lib/i18n';
import { docTypeKey, offeredActs, openedBy, refusalKey, statusTone, type OrgKycDecision, type OrgKycDoc } from '../../../features/org-kyc/org-kyc';
import { approveAction, cancelAction, requestAction, revealAction } from '../actions';
import { Button, Callout, StatusPill } from '@krishalaya/ui';

export const dynamic = 'force-dynamic';
export function generateMetadata(): Metadata {
  return { title: getTranslator().t('orgkyc.case'), robots: { index: false, follow: false } };
}

interface Case { document: OrgKycDoc; decisions: OrgKycDecision[]; organisation: { verified: boolean; requiredCount: number; satisfiedCount: number } }
// The REJECT grounds of the kyc_decision_reason vocabulary (0180 + 0256). admin-api re-checks every code against the vocabulary itself
// (ORG_KYC_REASON_REFUSED), so a ground retired there is refused by name, never applied.
const REJECT_GROUNDS = ['registration_unverifiable', 'gstin_not_matching', 'wrong_document', 'name_mismatch', 'number_mismatch', 'document_expired', 'blurry_image', 'other'] as const;

export default async function OrgKycCasePage(props: { params: Promise<{ id: string }>; searchParams: Promise<{ ok?: string; error?: string }> }) {
  const { id } = await props.params; const sp = await props.searchParams;
  await requireAdmin();
  const t = getTranslator();
  let c: Case | null = null; let notice: string | undefined;
  try { c = (await adminGet<Case>(`org-kyc/${encodeURIComponent(id)}`)).data; }
  catch (e) { notice = e instanceof AdminApiError && e.status === 403 ? 'orgkyc.restricted' : e instanceof AdminApiError && e.status === 404 ? 'orgkyc.refusal.NOT_FOUND' : 'orgkyc.error.case'; }
  const me = await adminUserId();
  const d = c?.document;
  const opened = c ? openedBy(c.decisions, me) : false;
  const can = d ? offeredActs(d, me, opened) : null;
  const k = d ? docTypeKey(d.docTypeCode) : null;

  return (
    <main className="kv-page">
      <nav className="kv-breadcrumb" aria-label={t.t('nav.breadcrumb')}>
        <Link href="/org-kyc">{t.t('orgkyc.title')}</Link> <span aria-hidden="true">/</span> <span>{t.t('orgkyc.case')}</span>
      </nav>
      {notice ? <Callout tone="danger" live="assertive">{t.t(notice)}</Callout> : null}
      {sp.ok ? <Callout tone="success" live="polite">{t.t(`orgkyc.ok.${sp.ok === 'approved' || sp.ok === 'cancelled' ? sp.ok : 'requested'}`)}</Callout> : null}
      {sp.error ? <Callout tone="danger" live="assertive">{t.t(refusalKey(sp.error))}</Callout> : null}
      {d && c && can ? <>
        <header className="kv-page__head">
          <h1>{k ? t.t(k) : d.docTypeCode} · {d.tenantName ?? d.tenantId}</h1>
          <p className="kv-page__sub"><StatusPill tone={statusTone(d.status)} icon={false} label={t.t(`orgkyc.status.${d.status}`)} /></p>
        </header>
        <Callout tone={c.organisation.verified ? 'success' : 'warning'}>
          {c.organisation.verified ? t.t('orgkyc.org.verified') : t.t('orgkyc.org.notVerified', { done: String(c.organisation.satisfiedCount), of: String(c.organisation.requiredCount) })}
        </Callout>
        <dl className="kv-detail__facts">
          <div><dt>{t.t('orgkyc.field.number')}</dt><dd className="kv-mono">{d.docNoMasked ?? t.t('common.dash')}</dd></div>
          <div><dt>{t.t('orgkyc.field.validUntil')}</dt><dd className="kv-mono">{d.validUntil ?? t.t('common.dash')}</dd></div>
          <div><dt>{t.t('orgkyc.field.request')}</dt><dd>{d.requestedBy ? t.t(`orgkyc.stage.requested.${d.requestedAct ?? 'verify'}`) : t.t('orgkyc.stage.awaitingRequest')}{d.requestReasonCode ? <> · <span className="kv-mono">{d.requestReasonCode}</span></> : null}</dd></div>
        </dl>
        {can.waitingForSomeoneElse ? <Callout tone="info">{t.t('orgkyc.waitingForSecond')}</Callout> : null}

        {can.reveal ? (
          <section className="kv-panel" aria-labelledby="ok-reveal">
            <h2 id="ok-reveal" className="kv-panel__title">{t.t('orgkyc.reveal.title')}</h2>
            <p className="kv-field__help">{t.t('orgkyc.reveal.help')}</p>
            <form action={revealAction}>
              <input type="hidden" name="id" value={d.id} />
              <div className="kv-field">
                <label className="kv-field__label" htmlFor="ok-reveal-reason">{t.t('orgkyc.reason')}</label>
                <input className="kv-input" id="ok-reveal-reason" name="reason" required minLength={20} maxLength={500} />
              </div>
              <Button type="submit">{t.t('orgkyc.reveal.submit')}</Button>
            </form>
          </section>
        ) : <Callout tone="warning">{t.t('orgkyc.refusal.NO_SCAN')}</Callout>}

        {can.request ? (
          <section className="kv-panel" aria-labelledby="ok-request">
            <h2 id="ok-request" className="kv-panel__title">{t.t('orgkyc.request.title')}</h2>
            <form action={requestAction}>
              <input type="hidden" name="id" value={d.id} />
              <fieldset className="kv-field">
                <legend className="kv-field__label">{t.t('orgkyc.request.act')}</legend>
                <label><input type="radio" name="act" value="verify" defaultChecked /> {t.t('orgkyc.act.verify')}</label>
                <label><input type="radio" name="act" value="reject" /> {t.t('orgkyc.act.reject')}</label>
              </fieldset>
              <div className="kv-field">
                <label className="kv-field__label" htmlFor="ok-ground">{t.t('orgkyc.request.ground')}</label>
                <select className="kv-input" id="ok-ground" name="reasonCode" defaultValue="">
                  <option value="">{t.t('common.dash')}</option>
                  {REJECT_GROUNDS.map((g) => <option key={g} value={g}>{g}</option>)}
                </select>
              </div>
              <div className="kv-field">
                <label className="kv-field__label" htmlFor="ok-note">{t.t('orgkyc.request.note')}</label>
                <input className="kv-input" id="ok-note" name="note" maxLength={500} />
              </div>
              <Button type="submit">{t.t('orgkyc.request.submit')}</Button>
            </form>
          </section>
        ) : d.status === 'pending' && !d.requestedBy && !opened ? <Callout tone="info">{t.t('orgkyc.refusal.EVIDENCE_NOT_OPENED')}</Callout> : null}

        {can.approve ? (
          <section className="kv-panel" aria-labelledby="ok-approve">
            <h2 id="ok-approve" className="kv-panel__title">{t.t(`orgkyc.approve.title.${d.requestedAct ?? 'verify'}`)}</h2>
            <form action={approveAction}>
              <input type="hidden" name="id" value={d.id} />
              <div className="kv-field">
                <label className="kv-field__label" htmlFor="ok-approve-reason">{t.t('orgkyc.reason')}</label>
                <input className="kv-input" id="ok-approve-reason" name="reason" required minLength={3} maxLength={300} />
              </div>
              <Button type="submit">{t.t('orgkyc.approve.submit')}</Button>
            </form>
          </section>
        ) : null}

        {can.cancel ? (
          <form action={cancelAction} className="kv-panel">
            <input type="hidden" name="id" value={d.id} />
            <div className="kv-field">
              <label className="kv-field__label" htmlFor="ok-cancel-reason">{t.t('orgkyc.reason')}</label>
              <input className="kv-input" id="ok-cancel-reason" name="reason" required minLength={3} maxLength={300} />
            </div>
            <Button type="submit" variant="secondary">{t.t('orgkyc.cancel.submit')}</Button>
          </form>
        ) : null}

        <section className="kv-panel" aria-labelledby="ok-history">
          <h2 id="ok-history" className="kv-panel__title">{t.t('orgkyc.history')}</h2>
          <ol>
            {c.decisions.map((x, i) => (
              <li key={i}><span className="kv-mono">{x.decidedAt}</span> · {t.t(`orgkyc.decision.${['reveal', 'verify', 'reject', 'submit', 'request_more', 'expire'].includes(x.act) ? x.act : 'other'}`)} · {x.via}</li>
            ))}
          </ol>
        </section>
      </> : null}
    </main>
  );
}
