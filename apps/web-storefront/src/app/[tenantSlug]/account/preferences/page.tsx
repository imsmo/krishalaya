// apps/web-storefront/src/app/[tenantSlug]/account/preferences/page.tsx · PC-56 STORE-4c · C1 — Preferences (canon W302) under the organisation's
// chrome (/<slug>/…). The page is the SHARED screen (components/account/PreferencesScreen.tsx — one copy for both chromes, founder Q13); this file
// only names the chrome. PROTECTED + dynamic; noindex.
import type { Metadata } from 'next';
import { getTranslator } from '../../../../lib/i18n';
import { PreferencesScreen } from '../../../../components/account/PreferencesScreen';
import { tenantChrome } from '../../../../features/store4a/account';

export const dynamic = 'force-dynamic';
type SP = Record<string, string | string[] | undefined>;

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslator()).t('store4c.prefs.title'), robots: { index: false, follow: false } };
}

export default async function Page(
  props: { params: Promise<{ tenantSlug: string }>; searchParams: Promise<SP> }
) {
  const searchParams = await props.searchParams;
  const params = await props.params;
  return PreferencesScreen({ chrome: tenantChrome(params.tenantSlug), searchParams });
}
