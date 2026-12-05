// apps/web-admin/src/app/ops/notices/page.tsx · PC-56 FOLLOW-2b (survey_follow2 item 2) — the platform's open ops notices.
// `platform_ops_notices` is the platform's only in-app alert queue: a setup call asked for, the SMS budget at 80 % / 100 %, a notice
// that could not be delivered, a dispute on an order that could not be paused. Until this wave no screen showed any of it, the
// reader dropped every platform (tenant-less) notice, and only setup calls could ever be closed. Gated by admin-api on
// ops.notices.read (founder N-Q1); acknowledge needs ops.notices.manage + step-up + a reason, and is audited.
import type { Metadata } from 'next';
import Link from 'next/link';
import { requireAdmin } from '../../../lib/admin-auth';
import { adminGet, AdminApiError } from '../../../lib/admin-client';
import { getTranslator } from '../../../lib/i18n';
import { refusalKey, scopeOf, SCOPES, type OpsNotice } from '../../../features/ops-notices/ops-notices';
import { OpsNoticesTable } from '../../../components/OpsNoticesTable';
import { Callout } from '@krishalaya/ui';
import { acknowledgeNoticeAction } from './actions';

export const dynamic = 'force-dynamic';
export function generateMetadata(): Metadata {
  return { title: getTranslator().t('opsn.title'), robots: { index: false, follow: false } };
}

export default async function OpsNoticesPage(props: { searchParams: Promise<{ scope?: string; ok?: string; error?: string }> }) {
  const sp = await props.searchParams;
  await requireAdmin();
  const tr = getTranslator();
  const t = (k: string, v?: Record<string, string | number>) => tr.t(k, v);
  const scope = scopeOf(sp.scope);
  let rows: OpsNotice[] = []; let notice: string | undefined;
  try { rows = (await adminGet<OpsNotice[]>('ops-notices', { scope: scope === 'all' ? undefined : scope, limit: 200 })).data ?? []; }
  catch (e) { notice = e instanceof AdminApiError && e.status === 403 ? 'opsn.restricted' : 'opsn.error.list'; }

  return (
    <main className="kv-page">
      <nav className="kv-breadcrumb" aria-label={t('nav.breadcrumb')}>
        <Link href="/support">{t('nav.support')}</Link> <span aria-hidden="true">/</span> <span>{t('opsn.title')}</span>
      </nav>
      <header className="kv-page__head">
        <h1>{t('opsn.title')}</h1>
        <p className="kv-page__sub">{t('opsn.sub')}</p>
      </header>
      {sp.ok === 'acknowledged' ? <Callout tone="success" live="polite">{t('opsn.ok.acknowledged')}</Callout> : null}
      {sp.error ? <Callout tone="danger" live="assertive">{t(refusalKey(sp.error))}</Callout> : null}
      {notice ? <Callout tone="danger" live="assertive">{t(notice)}</Callout> : null}
      <nav className="kv-tabs" aria-label={t('opsn.filter')}>
        {SCOPES.map((s) => <Link key={s} href={s === 'all' ? '/ops/notices' : `/ops/notices?scope=${s}`} aria-current={s === scope ? 'page' : undefined}>{t(`opsn.scope.${s}`)}</Link>)}
      </nav>
      {notice ? null : <OpsNoticesTable notices={rows} t={t} ackAction={acknowledgeNoticeAction} />}
    </main>
  );
}
