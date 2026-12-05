// apps/web-storefront/src/app/[tenantSlug]/refunds/page.tsx · PC-56 LEGAL-1 — a STORE's refunds policy under the organisation's chrome (`/<slug>/refunds`,
// and `/refunds` on its own host — brand-theme.ts `hostRewritePath`). The API answers the store's own published policy or the platform's (`source`);
// the tenant rides the client's X-Tenant-Slug. No flag (0223's named Law 10 exception: legal / info pages have no kill-switch).
import type { Metadata } from 'next';
import { policyMetadata, renderPolicyRoute } from '../../../components/legal/PolicyScreen';

export const dynamic = 'force-dynamic';

export async function generateMetadata(): Promise<Metadata> {
  return await policyMetadata('refunds');
}

export default async function TenantRefundsPage(props: { params: Promise<{ tenantSlug: string }> }) {
  const params = await props.params;
  return renderPolicyRoute('refunds', params.tenantSlug);
}
