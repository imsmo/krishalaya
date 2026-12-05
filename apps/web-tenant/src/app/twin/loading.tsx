// apps/web-tenant/src/app/twin/loading.tsx · the twin area's Loading state (W420 / W421 / W422 — PC-56 TENANT-12).
import { getTranslator } from '../../lib/i18n';

export default async function Loading() {
  const t = await getTranslator();
  return <div className="kv-loading" role="status" aria-live="polite">{t.t('twin.loading')}</div>;
}
