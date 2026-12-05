// apps/mobile/src/core/payments/checkout.ts · the Razorpay checkout boundary. We open the gateway SDK with the
// PUBLISHABLE key (config) + the gateway order id from our createIntent. The SDK returns a payment id +
// signature, but we DO NOT trust that on the client — capture is verified by the server's signed webhook; we
// only use the SDK result to know the user finished (vs cancelled) and then POLL our own payment status. The
// bearer token is never passed to Razorpay; no money is ever computed as a float in our code (amountMinor is a
// string; we hand the gateway a paise integer only at this boundary, as its API requires).
import RazorpayCheckout from 'react-native-razorpay';
import { config } from '../config';

export type CheckoutResult = { ok: true } | { ok: false; cancelled: boolean };

export interface CheckoutInput {
  gatewayOrderId: string;
  amountMinor: string;     // paise, as a string (Law 2)
  currencyCode?: string;
  description: string;
  prefill?: { name?: string; contact?: string; email?: string };
}

/** PC-56 FOLLOW-10a (LINT-2 M-1, refusing direction only) — the client twin of the server's minorToProviderNumber(): a paise
 *  amount reaches the gateway only as a positive whole number no larger than 2^53 − 1, where Number() is exact. Anything else
 *  (empty, fractional, negative, zero, non-numeric, too large) throws MINOR_UNITS_UNSAFE and the sheet never opens. Every amount
 *  that worked before is sent unchanged; the server mints the order and stays the authority on what is charged. */
export function providerAmount(amountMinor: string): number {
  if (typeof amountMinor !== 'string' || !/^[1-9][0-9]*$/.test(amountMinor) || BigInt(amountMinor) > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new Error('MINOR_UNITS_UNSAFE');
  }
  return Number(amountMinor);
}

/** Opens Razorpay checkout. Resolves ok=true when the user completed payment in the sheet (server still
 * confirms), or ok=false (cancelled = user dismissed). Throws only if the gateway can't be opened at all. */
export async function openCheckout(input: CheckoutInput): Promise<CheckoutResult> {
  if (!config.razorpayKeyId) throw new Error('razorpay key id not configured');
  const amount = providerAmount(input.amountMinor);   // PC-56 FOLLOW-10a: refused BEFORE the sheet opens, never rounded
  const options = {
    key: config.razorpayKeyId,
    order_id: input.gatewayOrderId,
    amount, // gateway requires an integer paise number at this boundary only
    currency: input.currencyCode ?? 'INR',
    name: 'Krishalaya',
    description: input.description,
    prefill: input.prefill ?? {},
    theme: { color: '#1e6f3f' },
  };
  try {
    await RazorpayCheckout.open(options);
    return { ok: true };
  } catch (e: unknown) {
    // Razorpay rejects with { code, description }; code 0 / "cancelled" = user dismissed.
    const code = (e as { code?: number; description?: string })?.code;
    const desc = (e as { description?: string })?.description ?? '';
    const cancelled = code === 0 || /cancel/i.test(desc);
    return { ok: false, cancelled };
  }
}
