// apps/web-tenant/src/app/marketplace/offers/coupons/loading.tsx · W130's Loading state (PC-56 TENANT-10b).
import { getTranslator } from '../../../../lib/i18n';

export default async function Loading() {
  const t = await getTranslator();
  return <div className="kv-loading" role="status" aria-live="polite">{t.t('cpn.loading')}</div>;
}
