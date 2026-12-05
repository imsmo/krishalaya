// apps/web-storefront/src/app/[tenantSlug]/account/addresses/[id]/edit/page.tsx · PC-56 STORE-4a · C1 — "Edit" an address (canon W3034–W3037) under the organisation's chrome.
// The page is the SHARED screen (components/account/AddressFormScreen.tsx — one copy for both chromes); a malformed id is "not found".
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getTranslator } from '../../../../../../lib/i18n';
import { AddressFormScreen } from '../../../../../../components/account/AddressFormScreen';
import { tenantChrome } from '../../../../../../features/store4a/account';

export const dynamic = 'force-dynamic';
type SP = Record<string, string | string[] | undefined>;
const UUID = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslator()).t('store4a.form.editTitle'), robots: { index: false, follow: false } };
}

export default async function Page(
  props: { params: Promise<{ tenantSlug: string; id: string }>; searchParams: Promise<SP> }
) {
  const searchParams = await props.searchParams;
  const params = await props.params;
  if (!UUID.test(params.id)) notFound();
  return AddressFormScreen({ chrome: tenantChrome(params.tenantSlug), id: params.id, searchParams });
}
