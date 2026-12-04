// apps/mobile/src/app/__tests__/render/notify1a-delivery-code.render-spec.tsx · NOTIFY-1a — the buyer order detail ((buyer)/orders/[id])
// draws "Your delivery code" ONLY when the delivery-code read returns a code (out for delivery); a null read (not out for delivery,
// refused, failed — orders.api degrades all of them to null) draws no card and the rest of the screen is unchanged.
import React from 'react';
import { Text } from 'react-native';
import { renderScreen } from '../../../test-utils/render';
import { resetExpoRouterMock, searchParams } from '../../../test-utils/expo-router-mock';
import BuyerOrderDetail from '../../(buyer)/orders/[id]';

const mockGetOrder = jest.fn();
const mockGetCode = jest.fn();

jest.mock('../../../core/flags/useFlag', () => ({ useFlag: () => true }));
jest.mock('../../../features/orders/orders.api', () => ({
  getOrder: (...a: unknown[]) => mockGetOrder(...a),
  getOrderDeliveryCode: (...a: unknown[]) => mockGetCode(...a),
  completeOrder: jest.fn(), cancelOrder: jest.fn(),
}));

const ORDER = {
  id: 'ord-1', orderNo: 'KV2026-0001', status: 'in_transit', paymentState: 'paid', currencyCode: 'INR',
  subtotalMinor: '50000', deliveryFeeMinor: '0', discountMinor: '0', taxMinor: '0', totalMinor: '50000',
  items: [{ listing_id: 'l1', title_snapshot: 'Wheat', quantity: '10', unit_code: 'kg', line_total_minor: '50000' }],
};
type R = Awaited<ReturnType<typeof renderScreen>>;
const flat = (x: unknown): string => (Array.isArray(x) ? x.map(flat).join('') : typeof x === 'string' || typeof x === 'number' ? String(x) : '');
const texts = (r: R): string[] => r.root.findAllByType(Text).map((n) => flat(n.props.children));
const card = (r: R) => r.root.findAll((n) => n.props?.testID === 'delivery-code-card');

beforeEach(() => { resetExpoRouterMock(); searchParams.id = 'ord-1'; mockGetOrder.mockReset(); mockGetCode.mockReset(); mockGetOrder.mockResolvedValue(ORDER); });

describe('NOTIFY-1a · (buyer)/orders/[id] — the delivery code card', () => {
  it('a code → the card: the heading, the code, "share it only with the rider"; read for THIS order', async () => {
    mockGetCode.mockResolvedValue('305718');
    const r = await renderScreen(<BuyerOrderDetail />);
    expect(card(r).length).toBeGreaterThan(0);
    const w = texts(r);
    expect(w).toContain('Your delivery code');
    expect(w).toContain('305718');
    expect(w).toContain('Share it only with the rider at your door.');
    expect(mockGetCode).toHaveBeenCalledWith('ord-1');
  });
  it('no code (null — not out for delivery, refused or failed) → no card; the order still renders', async () => {
    mockGetCode.mockResolvedValue(null);
    const r = await renderScreen(<BuyerOrderDetail />);
    expect(card(r)).toHaveLength(0);
    expect(texts(r)).not.toContain('Your delivery code');
    expect(texts(r)).toContain('Wheat');
  });
  it('the order failing to load → the code is never asked', async () => {
    mockGetOrder.mockResolvedValue(null);
    const r = await renderScreen(<BuyerOrderDetail />);
    expect(card(r)).toHaveLength(0);
    expect(mockGetCode).not.toHaveBeenCalled();
  });
});
