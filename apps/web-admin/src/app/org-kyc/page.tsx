// apps/web-admin/src/app/org-kyc/page.tsx · the platform's organisation KYC queue (PC-56 KYC-1c, founder D-10).
// An organisation's own staff can never certify its documents; this desk does, with TWO operators. The queue shows which documents await
// a first operator's request and which await a second operator's approval.
import type { Metadata } from 'next';
import Link from 'next/link';
import { requireAdmin } from '../../lib/admin-auth';
import { adminGet, AdminApiError } from '../../lib/admin-client';
import { getTranslator } from '../../lib/i18n';
import { docTypeKey, statusTone, type OrgKycDoc } from '../../features/org-kyc/org-kyc';
import { Callout, EmptyState, StatusPill } from '@krishalaya/ui';

export const dynamic = 'force-dynamic';
export function generateMetadata(): Metadata {
  return { title: getTranslator().t('orgkyc.title'), robots: { index: false, follow: false } };
}

const STATUSES = ['pending', 'verified', 'rejected', 'expired'] as const;

export default async function OrgKycQueuePage(props: { searchParams: Promise<{ status?: string; awaiting?: string }> }) {
  const sp = await props.searchParams;
  await requireAdmin();
  const t = getTranslator();
  const status = (STATUSES as readonly string[]).includes(sp.status ?? '') ? sp.status! : 'pending';
  const awaiting = sp.awaiting === 'request' || sp.awaiting === 'approval' ? sp.awaiting : undefined;
  let rows: OrgKycDoc[] = []; let notice: string | undefined;
  try { rows = (await adminGet<OrgKycDoc[]>('org-kyc', { status, awaiting, limit: 100 })).data ?? []; }
  catch (e) { notice = e instanceof AdminApiError && e.status === 403 ? 'orgkyc.restricted' : 'orgkyc.error.list'; }

  return (
    <main className="kv-page">
      <nav className="kv-breadcrumb" aria-label={t.t('nav.breadcrumb')}>
        <Link href="/tenants">{t.t('nav.tenants')}</Link> <span aria-hidden="true">/</span> <span>{t.t('orgkyc.title')}</span>
      </nav>
      <header className="kv-page__head">
        <h1>{t.t('orgkyc.title')}</h1>
        <p className="kv-page__sub">{t.t('orgkyc.sub')}</p>
      </header>
      {notice ? <Callout tone="danger" live="assertive">{t.t(notice)}</Callout> : null}
      <nav className="kv-tabs" aria-label={t.t('orgkyc.filter')}>
        {STATUSES.map((s) => <Link key={s} href={`/org-kyc?status=${s}`} aria-current={s === status ? 'page' : undefined}>{t.t(`orgkyc.status.${s}`)}</Link>)}
        {status === 'pending' ? <>
          <Link href="/org-kyc?status=pending&awaiting=request" aria-current={awaiting === 'request' ? 'page' : undefined}>{t.t('orgkyc.awaiting.request')}</Link>
          <Link href="/org-kyc?status=pending&awaiting=approval" aria-current={awaiting === 'approval' ? 'page' : undefined}>{t.t('orgkyc.awaiting.approval')}</Link>
        </> : null}
      </nav>
      {rows.length === 0 && !notice ? <EmptyState title={t.t('orgkyc.empty')} body={t.t('orgkyc.emptyBody')} /> : (
        <table className="kv-table">
          <caption className="kv-table__caption">{t.t('orgkyc.caption')}</caption>
          <thead><tr>
            <th scope="col">{t.t('orgkyc.col.organisation')}</th><th scope="col">{t.t('orgkyc.col.document')}</th>
            <th scope="col">{t.t('orgkyc.col.status')}</th><th scope="col">{t.t('orgkyc.col.stage')}</th><th scope="col">{t.t('orgkyc.col.submitted')}</th>
          </tr></thead>
          <tbody>
            {rows.map((r) => {
              const k = docTypeKey(r.docTypeCode);
              return (
                <tr key={r.id}>
                  <td><Link href={`/org-kyc/${r.id}`}>{r.tenantName ?? r.tenantId}</Link></td>
                  <td>{k ? t.t(k) : <span className="kv-mono">{r.docTypeCode}</span>}</td>
                  <td><StatusPill tone={statusTone(r.status)} icon={false} label={t.t(`orgkyc.status.${r.status}`)} /></td>
                  <td>{r.status !== 'pending' ? t.t('common.dash') : r.requestedBy ? t.t(`orgkyc.stage.requested.${r.requestedAct ?? 'verify'}`) : t.t('orgkyc.stage.awaitingRequest')}</td>
                  <td className="kv-mono">{r.createdAt}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </main>
  );
}
