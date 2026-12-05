// apps/web-storefront/src/app/[tenantSlug]/queued/page.tsx · PC-56 STORE-6a · C3 (canon W314) — "Money never queues", under the ORGANISATION's
// chrome (`/queued` on its own host). The SHARED screen; noindex.
import type { Metadata } from 'next';
import { getTranslator } from '../../../lib/i18n';
import { QueuedActionsScreen } from '../../../components/offline/QueuedActionsScreen';
import { tenantChrome } from '../../../features/store4a/account';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslator()).t('store6.queued.title'), robots: { index: false } };
}

export default async function Page(props: { params: Promise<{ tenantSlug: string }> }) {
  const params = await props.params;
  return <QueuedActionsScreen chrome={tenantChrome(params.tenantSlug)} />;
}
