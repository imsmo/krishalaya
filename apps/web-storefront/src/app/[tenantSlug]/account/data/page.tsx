// apps/web-storefront/src/app/[tenantSlug]/account/data/page.tsx · PC-56 STORE-4a · C1 — DataRights under the organisation's chrome (/<slug>/…). The page is the SHARED screen
// (components/account/DataRightsScreen.tsx — one copy for both chromes, founder Q13); this file only names the chrome. PROTECTED + dynamic; noindex.
import type { Metadata } from 'next';
import { getTranslator } from '../../../../lib/i18n';
import { DataRightsScreen } from '../../../../components/account/DataRightsScreen';
import { tenantChrome } from '../../../../features/store4a/account';

export const dynamic = 'force-dynamic';
type SP = Record<string, string | string[] | undefined>;

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslator()).t('store4a.data.title'), robots: { index: false, follow: false } };
}

export default async function Page(
  props: { params: Promise<{ tenantSlug: string }>; searchParams: Promise<SP> }
) {
  const searchParams = await props.searchParams;
  const params = await props.params;
  return DataRightsScreen({ chrome: tenantChrome(params.tenantSlug), searchParams });
}
