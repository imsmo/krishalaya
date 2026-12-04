// @krishalaya/sdk-js · NOTIFY-1a — the buyer's delivery-code read, pinned with an injected fake fetch (no network): the GET path, the
// code passed through only as the server sent it (6 digits while out for delivery, null otherwise with the reason in `state`), and a
// refusal arriving as SdkError with its status.
import { createClient } from '../client';
import { SdkError } from '../errors';
import type { OrderDeliveryCode } from '../types';

type Call = { url: string; init: RequestInit };
function fakeFetch(handler: (call: Call) => { status?: number; body?: unknown }) {
  const calls: Call[] = [];
  const fn = (async (url: unknown, init: unknown) => {
    const call = { url: String(url), init: (init ?? {}) as RequestInit }; calls.push(call);
    const r = handler(call); const status = r.status ?? 200;
    return { ok: status >= 200 && status < 300, status, headers: { get: () => null }, text: async () => (r.body === undefined ? '' : JSON.stringify(r.body)) } as unknown as Response;
  }) as unknown as typeof fetch;
  return { fn, calls };
}
const client = (fn: typeof fetch) => createClient({ baseUrl: 'https://api.test', getToken: () => 'tok', tenantSlug: 'anand-fpo', fetchImpl: fn });

describe('NOTIFY-1a · SDK orders.deliveryCode', () => {
  it('GETs orders/:id/delivery-code and returns the code while out for delivery', async () => {
    const body: OrderDeliveryCode = { deliveryCode: '000000', state: 'out_for_delivery', computedAt: '2026-12-04T10:00:00.000Z' };
    const { fn, calls } = fakeFetch(() => ({ body: { data: body } }));
    expect(await client(fn).orders.deliveryCode('o 1')).toEqual(body);
    expect([new URL(calls[0].url).pathname, calls[0].init.method ?? 'GET']).toEqual(['/v1/orders/o%201/delivery-code', 'GET']);
    expect(calls[0].url).not.toContain('000000');
  });
  it('returns a null code with its reason when the shipment is not out for delivery', async () => {
    const body: OrderDeliveryCode = { deliveryCode: null, state: 'not_out_for_delivery', computedAt: '2026-12-04T10:00:00.000Z' };
    const { fn } = fakeFetch(() => ({ body: { data: body } }));
    const r = await client(fn).orders.deliveryCode('o1');
    expect([r.deliveryCode, r.state]).toEqual([null, 'not_out_for_delivery']);
  });
  it('a refused read (non-buyer) arrives as SdkError with its status', async () => {
    const { fn } = fakeFetch(() => ({ status: 403, body: { error: { code: 'ORDER_FORBIDDEN', message: 'no' } } }));
    try { await client(fn).orders.deliveryCode('o1'); throw new Error('not refused'); } catch (e) {
      expect([(e as SdkError).code, (e as SdkError).status]).toEqual(['ORDER_FORBIDDEN', 403]);
    }
  });
});
