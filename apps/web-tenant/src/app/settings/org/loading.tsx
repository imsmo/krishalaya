// apps/web-tenant/src/app/settings/org/loading.tsx · W186's Loading state — PC-56 TENANT-13b.
import { getTranslator } from '../../../lib/i18n';

export default async function Loading() {
  const t = await getTranslator();
  return <div className="kv-loading" role="status" aria-live="polite">{t.t('os.loading')}</div>;
}
