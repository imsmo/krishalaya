// apps/web-storefront/src/components/sweep/DeliveryCodeCard.tsx · NOTIFY-1a — THE BUYER'S DELIVERY CODE on `/<slug>/orders/[id]`, right above "The
// delivery". Server component; the page reads `api.orders.deliveryCode(id)` (the order's own BUYER only, `no-store`) only while this store's
// `logistics` flag is ON, and passes the code through `shownDeliveryCode` (features/sweep/delivery-code.ts): the card exists ONLY for a 6-digit
// code — a null code, any other shape, or a failed read draws nothing (fail soft: the rest of the page is untouched, Law 12). The code is never
// logged, never put in a URL or an attribute, and the page is dynamic (never cached; order pages are never kept offline — store6/sw-rules).
import { getTranslator } from '../../lib/i18n';

export async function DeliveryCodeCard({ code }: { code: string | null }) {
  if (!code) return null;
  const t = await getTranslator();
  return (
    <section className="kv-order__section kv-delivery-code" aria-labelledby="delivery-code-h" data-kv-delivery-code="shown">
      <h2 id="delivery-code-h">{t.t('notify1a.deliveryCode.title')}</h2>
      <p className="kv-delivery-code__code"><code className="kv-mono">{code}</code></p>
      <p className="kv-delivery-code__share">{t.t('notify1a.deliveryCode.share')}</p>
    </section>
  );
}
