// apps/web-tenant/src/app/ops/logistics/cold-chain/exports/[id]/page.tsx · W2534 (export queued) + W2535 (export ready) for the cold-chain
// datasets (`logistics.cold_chain_trail`, `logistics.cold_chain_breaches`) — the receipt notes say the file is UNSIGNED — PC-56 TENANT-SW-e. The 6e-2 receipt page, as `/dairy/insights/exports/[id]`: position + an ETA
// labelled as an estimate (or "no estimate yet"), then the receipt (file name, data rows, sha256, generated-at, requester) and a
// 15-minute download link whose every fetch is logged. Refused figures are not rows; the receipt's notes say which.
import type { Metadata } from 'next';
import Link from 'next/link';
import { SdkError } from '@krishalaya/sdk-js';
import type { ExportJob } from '@krishalaya/sdk-js';
import { formatDate, formatNumber } from '@krishalaya/i18n';
import { requireSession } from '../../../../../../lib/session';
import { tenantClient } from '../../../../../../lib/api-client';
import { getTranslator, getLang } from '../../../../../../lib/i18n';
import { byteParts, byteUnitKey, downloadErrorKey, downloadStateKey, etaKey, etaParts, etaUnitKey, exportState, exportTitleKey, exportTransportState, failureKeyFor, shaGroups } from '../../../../../../features/dairy/exports';
import { BREACHES_HREF, coldExportHref } from '../../../../../../features/swe/console';
import { mintColdDownloadAction } from './actions';

export const dynamic = 'force-dynamic';
export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslator()).t('dairy.export.title.queued'), robots: { index: false, follow: false } };
}
const when = (iso: string | null, lang: string) => (iso ? formatDate(iso, lang, { dateStyle: 'medium', timeStyle: 'short' }) : null);
const stateKey = (s: string) => (['notEnabled', 'restricted', 'notFound', 'error'].includes(s) ? `swe.export.state.${s}` : `dairy.export.state.${s}`);

export default async function ColdExportPage(
  props: { params: Promise<{ id: string }>; searchParams: Promise<{ error?: string }> }
) {
  const searchParams = await props.searchParams;
  const params = await props.params;
  const id = params.id;
  await requireSession(coldExportHref(id));
  const t = await getTranslator(); const lang = await getLang();
  let job: ExportJob | null = null; let state: string = 'error';
  try { job = await tenantClient().exportsPlane.get(id); state = exportState(job); }
  catch (e) { const err = e instanceof SdkError ? e : null; state = exportTransportState(err?.code ?? 'generic', err?.status) ?? 'error'; }
  const downloadError = downloadErrorKey(searchParams.error);
  const receipt = job?.receipt ?? null;
  const title = exportTitleKey(state as Parameters<typeof exportTitleKey>[0]);

  return (
    <section>
      <nav className="kv-field__hint"><Link href={BREACHES_HREF} className="kv-btn--link">{t.t('swe.cold.breaches')}</Link> › {t.t(title)}</nav>
      <h1>{t.t(title)}</h1>
      <p className="kv-field__hint">{t.t('swe.export.lead')}</p>
      {downloadError && <div className="kv-error" role="alert"><p>{t.t(downloadError)}</p><p className="kv-field__hint">{t.t('dairy.export.refused.logged')}</p></div>}

      {!job && (
        <div className={state === 'error' ? 'kv-error' : 'kv-card kv-card--notice'} role={state === 'error' ? 'alert' : 'status'}>
          <p>{t.t(stateKey(state))}</p>
          {state === 'error' && <p><Link href={coldExportHref(id)} className="kv-btn--link">{t.t('swe.retry')}</Link> <span className="kv-field__hint">{t.t('swe.export.retryHint')}</span></p>}
          <p><Link href={BREACHES_HREF} className="kv-btn kv-btn--secondary">{t.t('form.backToScreen')}</Link></p>
        </div>
      )}

      {/* W2473 · queued / running */}
      {job && (state === 'queued' || state === 'running') && (
        <div className="kv-card" role="status" aria-live="polite">
          <p>{t.t(stateKey(state))}</p>
          {job.standing && (
            <dl className="kv-dl">
              <dt>{t.t('dairy.export.position')}</dt><dd><strong>{formatNumber(job.standing.position, lang)}</strong> <span className="kv-field__hint">({t.t('dairy.export.ahead')} {formatNumber(job.standing.ahead, lang)})</span></dd>
              <dt>{t.t('dairy.export.eta')}</dt>
              <dd>{job.standing.eta.kind === 'estimate'
                ? (() => { const p = etaParts(job.standing!.eta.kind === 'estimate' ? job.standing!.eta.seconds : 0); return <><strong>{formatNumber(p.value, lang)} {t.t(etaUnitKey(p.unit))}</strong> <span className="kv-badge kv-badge--muted">{t.t(etaKey(job.standing!.eta))}</span></>; })()
                : <span className="kv-badge kv-badge--muted">{t.t(etaKey(job.standing.eta))}</span>}</dd>
            </dl>
          )}
          <p className="kv-field__hint">{t.t('dairy.export.queued.at')} {when(job.queuedAt, lang)} · {t.t('dairy.export.requester')} <code>{job.requestedBy}</code></p>
          <p><Link href={coldExportHref(id)} className="kv-btn kv-btn--primary">{t.t('dairy.export.checkReady')}</Link>{' '}<Link href={BREACHES_HREF} className="kv-btn kv-btn--secondary">{t.t('form.backToScreen')}</Link></p>
        </div>
      )}

      {job && state === 'failed' && (
        <div className="kv-error" role="alert">
          <p>{t.t(stateKey('failed'))}</p>
          <p>{t.t(failureKeyFor(job.failure?.code ?? ''))} <code>{job.failure?.code}</code></p>
          <p><Link href={BREACHES_HREF} className="kv-btn kv-btn--secondary">{t.t('form.backToScreen')}</Link></p>
        </div>
      )}

      {/* W2474 · ready / expired — the receipt */}
      {job && receipt && (state === 'ready' || state === 'expired') && (
        <div className={state === 'expired' ? 'kv-card kv-card--notice' : 'kv-card'} role="status">
          <p>{t.t(stateKey(state))}</p>
          <h2>{t.t('dairy.export.receipt.title')}</h2>
          <dl className="kv-dl">
            <dt>{t.t('dairy.export.receipt.fileName')}</dt><dd><code>{receipt.fileName}</code></dd>
            <dt>{t.t('dairy.export.receipt.rowCount')}</dt><dd>{formatNumber(receipt.rowCount, lang)} <span className="kv-field__hint">{t.t('dairy.export.receipt.rowsBasis')}</span></dd>
            <dt>{t.t('dairy.export.receipt.sha256')}</dt><dd><code style={{ overflowWrap: 'anywhere' }}>{shaGroups(receipt.sha256)}</code></dd>
            <dt>{t.t('dairy.export.receipt.generatedAt')}</dt><dd>{when(receipt.generatedAt, lang)}</dd>
            <dt>{t.t('dairy.export.receipt.requester')}</dt><dd><code>{receipt.requestedBy}</code></dd>
            <dt>{t.t('dairy.export.receipt.size')}</dt><dd>{(() => { const b = byteParts(receipt.byteSize); return <>{formatNumber(b.value, lang)} {t.t(byteUnitKey(b.unit))}</>; })()}</dd>
          </dl>
          {receipt.notes.length > 0 && <><h3>{t.t('dairy.export.receipt.notes')}</h3><p className="kv-field__hint">{t.t('dairy.export.receipt.notesLead')}</p><ul className="kv-list">{receipt.notes.map((n) => <li key={n}>{n}</li>)}</ul></>}
          {job.download.kind === 'available' ? (
            <form action={mintColdDownloadAction}>
              <input type="hidden" name="id" value={job.id} />
              <button type="submit" className="kv-btn kv-btn--primary">{t.t('dairy.export.download.button')}</button>
              <p className="kv-field__hint">{t.t('dairy.export.download.ttl')} {formatNumber(Math.round(job.download.linkTtlSec / 60), lang)} {t.t('dairy.export.eta.unit.minutes')} · {t.t('dairy.export.download.logged')}</p>
            </form>
          ) : <p className="kv-badge kv-badge--muted">{t.t(downloadStateKey(job.download) ?? 'common.dash')}</p>}
          <p><Link href={BREACHES_HREF} className="kv-btn kv-btn--secondary">{t.t('form.backToScreen')}</Link></p>
        </div>
      )}
    </section>
  );
}
