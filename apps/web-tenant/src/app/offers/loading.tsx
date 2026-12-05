// apps/web-tenant/src/app/offers/loading.tsx · loading boundary for the offers list / inbox.
import { getTranslator } from '../../lib/i18n';

export default async function Loading() {
  const t = await getTranslator();
  return <div className="kv-loading" role="status" aria-live="polite">{t.t('common.loading')}</div>;
}
