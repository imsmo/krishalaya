// apps/web-storefront/src/app/(platform)/certificates/page.tsx · PC-56 STORE-5b · C4 (canon W305) — the certificate LOOKUP under the PLATFORM chrome:
// `?no=<number>&org=<the organisation's web name>` (a number is looked up within one organisation). The SHARED screen; noindex.
import type { Metadata } from 'next';
import { getTranslator } from '../../../lib/i18n';
import { CertificateScreen } from '../../../components/trace/CertificateScreen';
import { PLATFORM_CHROME } from '../../../features/store4a/account';

export const dynamic = 'force-dynamic';
type SP = Record<string, string | string[] | undefined>;

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslator()).t('store5b.cert.title'), robots: { index: false } };
}

export default async function Page(props: { searchParams: Promise<SP> }) {
  const searchParams = await props.searchParams;
  return CertificateScreen({ chrome: PLATFORM_CHROME, searchParams });
}
