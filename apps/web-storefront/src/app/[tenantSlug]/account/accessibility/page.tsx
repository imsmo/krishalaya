// apps/web-storefront/src/app/[tenantSlug]/account/accessibility/page.tsx · PC-56 STORE-5a · C4 — Accessibility (canon W324) under the
// organisation's chrome (/<slug>/…). The page is the SHARED screen (components/account/AccessibilityScreen.tsx — one copy for both chromes);
// this file only names the chrome. Dynamic; noindex; no sign-in (a device preference, founder D4).
import type { Metadata } from 'next';
import { getTranslator } from '../../../../lib/i18n';
import { AccessibilityScreen } from '../../../../components/account/AccessibilityScreen';
import { tenantChrome } from '../../../../features/store4a/account';

export const dynamic = 'force-dynamic';
type SP = Record<string, string | string[] | undefined>;

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslator()).t('store5a.a11y.title'), robots: { index: false, follow: false } };
}

export default async function Page(
  props: { params: Promise<{ tenantSlug: string }>; searchParams: Promise<SP> }
) {
  const searchParams = await props.searchParams;
  const params = await props.params;
  return await AccessibilityScreen({ chrome: tenantChrome(params.tenantSlug), searchParams });
}
