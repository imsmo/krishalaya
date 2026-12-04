// apps/web-storefront/src/features/sweep/delivery-code.ts · NOTIFY-1a — PURE. Which delivery code the order page may print: ONLY a 6-digit string
// from a read that succeeded (the API sends one only while the shipment is out for delivery). Anything else — null, a failed read, another
// shape — prints nothing. Never logged; never placed in a URL.
import type { OrderDeliveryCode } from '@krishalaya/sdk-js';

export function shownDeliveryCode(read: Pick<OrderDeliveryCode, 'deliveryCode'> | null | undefined): string | null {
  const c = read?.deliveryCode;
  return typeof c === 'string' && /^[0-9]{6}$/.test(c) ? c : null;
}
