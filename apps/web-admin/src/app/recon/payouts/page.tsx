// apps/web-admin/src/app/recon/payouts/page.tsx · W066, payout batches (PC-56 ADMIN-6b).
//
// "payout_batches → payouts (RazorpayX) · wages ride the priority lane · every batch checker-approved before execution."
// THE LAST CLAUSE WAS NOT TRUE OF ANYTHING. `payout-execution.cadence-job.ts` claimed every queued payout on a
// five-minute timer with no reference to a batch at all, and `payout_batches` has never had an approval column. 0114
// adds the columns and the trigger; this is the screen that uses them.
//
// AND THE TABLE IS EMPTY IN PRODUCTION. The only caller of `PayoutBatchService.runBatch` was `WagePriorityLaneJob`, which
// was registered in no module and no job registry — both are DELETED (PC-56 FOLLOW-1a, founder D-3), so nothing opens an
// admin-plane `open` batch at all. The empty state below is the state this screen is actually in, and it says why rather
// than implying a quiet day. (Tenant-plane batches are prepared/approved in apps/api and paid at their execute_at.)
import type { Metadata } from 'next';
import Link from 'next/link';
import { requireAdmin } from '../../../lib/admin-auth';
import { adminGet, AdminApiError } from '../../../lib/admin-client';
import { getTranslator } from '../../../lib/i18n';
import { Button, Callout, Chip, EmptyState, StatusPill } from '@krishalaya/ui';
import {
  BATCH_FILTER_STATUSES, formatMinor, phaseTone, phaseKey, executionSummary, statusPhase, type Phase,
} from '../../../features/payouts/payouts';

export const dynamic = 'force-dynamic';

export function generateMetadata(): Metadata {
  return { title: getTranslator().t('po.batches.title'), robots: { index: false, follow: false } };
}

interface BatchRow {
  id: string; tenantId: string | null; batchType: string; count: number; status: string; phase: Phase;
  settledMinor: string; openedByAdminId: string | null; approvedByAdminId: string | null; approvedAt: string | null;
  returnedAt: string | null; returnReason: string | null; executedAt: string | null; createdAt: string;
}
interface Meta {
  nextCursor: string | null;
  tenantRequired?: boolean;
  /** PC-56 FOLLOW-15 R-2: aggregates per tenant (0272's platform_payout_batch_summary) — counts, held money and age; never a payee. */
  awaitingChecker: {
    tenantId: string; pendingApproval: number; notYetSubmitted: number; approved: number; executing: number;
    oldestPendingSeconds: number | null; held: { currencyCode: string; heldMinor: string }[];
  }[];
  held: { currencyCode: string; totalMinor: string }[];
}

// PC-56 FOLLOW-12: the machine's states (+ legacy `returned`), from the feature module — the old six missed pending_approval,
// rejected and expired, so the batches a checker actually signs could not be filtered for.
const STATUSES = BATCH_FILTER_STATUSES;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function PayoutBatchesPage(
  props: {
    searchParams: Promise<{ status?: string; batchType?: string; tenantId?: string; cursor?: string }>;
  }
) {
  const searchParams = await props.searchParams;
  await requireAdmin();
  const t = getTranslator();
  const status = (STATUSES as readonly string[]).includes(searchParams.status ?? '') ? searchParams.status : undefined;
  const batchType = searchParams.batchType?.trim() || undefined;
  // FOLLOW-12: payout_batches is FORCE RLS and the god-mode realm holds no BYPASSRLS, so the list is a list of ONE tenant.
  const tenantId = UUID_RE.test(searchParams.tenantId?.trim() ?? '') ? searchParams.tenantId!.trim() : undefined;

  let rows: BatchRow[] = []; let meta: Meta | undefined; let notice: string | undefined;
  try {
    const q = new URLSearchParams();
    if (status) q.set('status', status);
    if (batchType) q.set('batchType', batchType);
    if (tenantId) q.set('tenantId', tenantId);
    if (searchParams.cursor) q.set('cursor', searchParams.cursor);
    const res = await adminGet<BatchRow[]>(`payouts/batches?${q.toString()}`);
    rows = res.data ?? []; meta = res.meta as unknown as Meta;
  } catch (e) {
    notice = e instanceof AdminApiError && e.status === 403 ? 'po.restricted.batches' : 'po.error.batches';
  }

  // A filter preserved across paging. W066's pager carried nothing before this screen existed, and the ADMIN-1 finding
  // (page 2 of a search silently becoming page 2 of everything) applies to any list with both a filter and a cursor.
  const withFilters = (extra: Record<string, string | undefined>) => {
    const q = new URLSearchParams();
    if (status) q.set('status', status);
    if (batchType) q.set('batchType', batchType);
    if (tenantId) q.set('tenantId', tenantId);
    for (const [k, v] of Object.entries(extra)) if (v) q.set(k, v);
    const s = q.toString();
    return s ? `/recon/payouts?${s}` : '/recon/payouts';
  };

  return (
    <main className="kv-page">
      <nav className="kv-breadcrumb" aria-label={t.t('nav.breadcrumb')}>
        <Link href="/recon">{t.t('nav.recon')}</Link> <span aria-hidden="true">/</span> <span>{t.t('po.batches.title')}</span>
      </nav>

      <header className="kv-page__head">
        <h1>{t.t('po.batches.title')}</h1>
        <p className="kv-page__sub">{t.t('po.batches.sub')}</p>
      </header>

      {notice ? <Callout tone="danger" live="assertive">{t.t(notice)}</Callout> : null}

      {/* THE GATE'S OWN NUMBER. A gate that holds money silently is indistinguishable from a stalled queue — 0113's
          lesson, where the recon staleness alarm could never fire because its gauge was a hardcoded 0. */}
      {meta?.held?.length ? (
        <Callout tone="warning" live="polite">
          {meta.held.map((h) => t.t('po.held', { amount: formatMinor(h.totalMinor, h.currencyCode) })).join(' ')}
        </Callout>
      ) : null}

      {/* W066's alert strip — PC-56 FOLLOW-15 R-2: one row per ORGANISATION, aggregates only (counts, held money, the oldest wait),
          from 0272's definer. The platform counts; it never signs — the checker is a member of that organisation. "Not yet submitted"
          is an open run batch nobody in the organisation has put up for approval yet. */}
      {meta?.awaitingChecker?.length ? (
        <section className="kv-panel is-warn" aria-labelledby="po-awaiting">
          <h2 id="po-awaiting" className="kv-panel__title">{t.t('po.awaiting.title')}</h2>
          <ul className="kv-stat-row">
            {meta.awaitingChecker.map((a) => (
              <li key={a.tenantId}>
                <Link href={`/recon/payouts?tenantId=${encodeURIComponent(a.tenantId)}&status=pending_approval`}>{t.t('po.awaiting.tenant', { id: a.tenantId.slice(0, 8) })}</Link>{' '}
                {t.t('po.awaiting.pending', { n: String(a.pendingApproval) })} · {t.t('po.awaiting.notSubmitted', { n: String(a.notYetSubmitted) })}
                {a.held.map((h) => ` · ${formatMinor(h.heldMinor, h.currencyCode)}`).join('')}
                {a.oldestPendingSeconds !== null ? ` · ${t.t('po.awaiting.oldest', { hours: String(Math.floor(a.oldestPendingSeconds / 3600)) })}` : ''}
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <form className="kv-filters" method="get" action="/recon/payouts">
        <div className="kv-chips" role="group" aria-label={t.t('po.filter.status')}>
          <Chip as={Link} href={withFilters({ status: undefined })} active={!status}>
            {t.t('common.all')}
          </Chip>
          {STATUSES.map((s) => (
            <Chip as={Link} key={s} href={(() => { const q = new URLSearchParams(); q.set('status', s); if (batchType) q.set('batchType', batchType); if (tenantId) q.set('tenantId', tenantId); return `/recon/payouts?${q.toString()}`; })()} active={status === s}>
              {t.t(phaseKey(statusPhase(s)))}
            </Chip>
          ))}
        </div>
        <div className="kv-field">
          <label className="kv-field__label" htmlFor="po-tenant">{t.t('po.filter.tenant')}</label>
          <input className="kv-input" id="po-tenant" name="tenantId" defaultValue={tenantId ?? ''} maxLength={36} />
        </div>
        <div className="kv-field">
          <label className="kv-field__label" htmlFor="po-type">{t.t('po.filter.type')}</label>
          <input className="kv-input" id="po-type" name="batchType" defaultValue={batchType ?? ''} maxLength={40} />
        </div>
        <Button type="submit">{t.t('common.apply')}</Button>
      </form>

      {meta?.tenantRequired ? (
        // FOLLOW-12: not "no batches" — this realm cannot see any batch until a tenant is named.
        <Callout tone="info" live="polite">{t.t('po.batches.tenantRequired')}</Callout>
      ) : rows.length === 0 && !notice ? (
        // THE EMPTY STATE NAMES THE DEFECT rather than describing a quiet day. Until the batch writer is scheduled
        // there will never be a row here, and an operator told "no batches this window" would wait for one.
        <EmptyState variant="empty" title={t.t('po.batches.empty.title')} body={t.t('po.batches.empty.body')} />
      ) : (
        <table className="kv-table">
          <caption className="kv-table__caption">{t.t('po.batches.caption')}</caption>
          <thead>
            <tr>
              <th scope="col">{t.t('po.col.created')}</th>
              <th scope="col">{t.t('po.col.batch')}</th>
              <th scope="col">{t.t('po.col.type')}</th>
              <th scope="col">{t.t('po.col.count')}</th>
              <th scope="col">{t.t('po.col.settled')}</th>
              <th scope="col">{t.t('po.col.status')}</th>
              <th scope="col">{t.t('po.col.executed')}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((b) => {
              const ex = executionSummary({ phase: b.phase, count: b.count, executedAt: b.executedAt });
              return (
                <tr key={b.id}>
                  <td>{b.createdAt.slice(0, 16).replace('T', ' ')}</td>
                  <td><Link href={`/recon/payouts/${encodeURIComponent(b.id)}${b.tenantId ? `?tenantId=${encodeURIComponent(b.tenantId)}` : ''}`}>{b.id.slice(0, 8)}</Link></td>
                  <td>{b.batchType}</td>
                  <td>{b.count}</td>
                  {/* Labelled SETTLED, not "total". `total_minor` accumulates only as disbursements succeed, so it is 0
                      on every batch awaiting approval — a column headed "Total" would read as "nothing to approve". */}
                  <td>{formatMinor(b.settledMinor)}</td>
                  <td><StatusPill tone={phaseTone(b.phase)} label={t.t(phaseKey(b.phase))} /></td>
                  <td>{ex ? ex.at.slice(11, 16) : '—'}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}

      {meta?.nextCursor ? (
        <nav className="kv-pager" aria-label={t.t('common.pagination')}>
          <Button as={Link} href={withFilters({ cursor: meta.nextCursor })}>{t.t('common.next')}</Button>
        </nav>
      ) : null}
    </main>
  );
}
