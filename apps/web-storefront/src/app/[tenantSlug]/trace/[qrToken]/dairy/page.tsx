// apps/web-storefront/src/app/[tenantSlug]/trace/[qrToken]/dairy/page.tsx · PC-56 STORE-5b · C5 (canon W306) — the dairy trace, REFUSED (founder D6), under
// the ORGANISATION's chrome. The SHARED screen (components/trace/DairyTraceScreen.tsx); noindex.
import type { Metadata } from 'next';
import { getTranslator } from '../../../../../lib/i18n';
import { DairyTraceScreen } from '../../../../../components/trace/DairyTraceScreen';
import { tenantChrome } from '../../../../../features/store4a/account';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslator()).t('store5b.dairy.title'), robots: { index: false } };
}

export default async function Page(props: { params: Promise<{ tenantSlug: string; qrToken: string }> }) {
  const params = await props.params;
  return await DairyTraceScreen({ chrome: tenantChrome(params.tenantSlug), qrToken: params.qrToken });
}
