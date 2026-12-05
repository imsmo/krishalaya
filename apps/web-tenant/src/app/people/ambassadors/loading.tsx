// apps/web-tenant/src/app/people/ambassadors/loading.tsx · W159's Loading state (PC-56 TENANT-10a).
import { getTranslator } from '../../../lib/i18n';

export default async function Loading() {
  const t = await getTranslator();
  return <div className="kv-loading" role="status" aria-live="polite">{t.t('amb.loading')}</div>;
}
