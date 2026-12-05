// apps/web-tenant/src/app/kyc/bank-checks/page.tsx · PC-56 FOLLOW-1e (F-13) · THE BANK-CHECK DESK — the ₹1 checks whose registered name
// did not pass the organisation's name rule, waiting for a second person (API `GET kyc/desk/bank-checks`, KYC-1b E-3). Linked from the
// KYC desk (W157). States: flagged off (the API's 404, the `kyc` flag), restricted (not a reviewer: NO_PERMISSION), couldn't load
// (Retry is a page load), empty, the queue. The queue never carries a registered name or an account number; see BankChecksQueue.tsx.
import type { Metadata } from 'next';
import Link from 'next/link';
import { randomUUID } from 'node:crypto';
import { formatDate, formatNumber } from '@krishalaya/i18n';
import { SdkError } from '@krishalaya/sdk-js';
import type { BankCheckDeskRow } from '@krishalaya/sdk-js';
import { tenantClient } from '../../../lib/api-client';
import { requireSession } from '../../../lib/session';
import { getTranslator, getLang } from '../../../lib/i18n';
import { KYC_DESK_HREF } from '../../../features/kyc/desk';
import { BANK_CHECKS_HREF, BANK_LABEL_KEYS, bankDeskState, isBankDecision, parseBankCodes, queueRowView } from '../../../features/kyc/bank-checks';
import { BankChecksQueue } from '../../../components/kyc/BankChecksQueue';
import { decideBankCheckAction, revealBankCheckAction } from './actions';

export const dynamic = 'force-dynamic';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslator()).t('kyc.bank.title'), robots: { index: false, follow: false } };
}

export default async function BankChecksDeskPage(
  props: { searchParams: Promise<Record<string, string | string[] | undefined>> }
) {
  const searchParams = await props.searchParams;
  await requireSession(BANK_CHECKS_HREF);
  const t = await getTranslator();
  const lang = await getLang();
  const labels: Record<string, string> = Object.fromEntries(BANK_LABEL_KEYS.map((k) => [k, t.t(k)]));
  const back = <p className="kv-field__hint"><Link href={KYC_DESK_HREF} className="kv-btn--link">{t.t('kyc.bank.back')}</Link></p>;

  let rows: BankCheckDeskRow[] | null = null; let state: 'notEnabled' | 'restricted' | 'error' | null = null;
  try { rows = await tenantClient().kycDesk.bankChecks.list(); }
  catch (e) { const err = e instanceof SdkError ? e : null; state = bankDeskState(err?.code, err?.status, err?.details); }

  if (!rows) {
    return (
      <section data-kv-bank-desk={state ?? 'error'}>
        <h1>{t.t('kyc.bank.title')}</h1>
        {back}
        <div className={state === 'error' ? 'kv-error' : 'kv-card kv-card--notice'} role={state === 'error' ? 'alert' : 'status'}>
          <p>{t.t(`kyc.bank.state.${state ?? 'error'}`)}</p>
          {state === 'error' && <p><Link href={BANK_CHECKS_HREF} className="kv-btn--link">{t.t('kyc.bank.retryLoad')}</Link></p>}
        </div>
      </section>
    );
  }

  const done = typeof searchParams.done === 'string' && isBankDecision(searchParams.done) ? searchParams.done : null;
  return (
    <BankChecksQueue
      rows={rows.map(queueRowView)}
      labels={labels}
      done={done}
      codes={parseBankCodes(searchParams.error)}
      fmtDate={(iso) => formatDate(iso, lang, { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Kolkata' })}
      fmtScore={(n) => formatNumber(n, lang)}
      mintKey={() => randomUUID()}
      reveal={revealBankCheckAction}
      decide={decideBankCheckAction}
      backLink={back}
    />
  );
}
