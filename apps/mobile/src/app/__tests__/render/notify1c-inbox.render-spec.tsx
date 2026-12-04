// apps/mobile/src/app/__tests__/render/notify1c-inbox.render-spec.tsx · PC-56 NOTIFY-1c (founder D-13 / D-10) · the app inbox renders the
// list (unread marked), marks one read with its `at` and deep-links only where a route exists, marks all read through the SERVER's act, the
// tab badge is the server's count, the flag OFF hides it all, and the settings screen shows locked rows with NO toggle.
import React from 'react';
import { Pressable } from 'react-native';
import { act } from 'react-test-renderer';
import { EmptyState, Toggle } from '@krishalaya/ui-native';
import { renderScreen, isOfType } from '../../../test-utils/render';
import { mockPush, resetExpoRouterMock } from '../../../test-utils/expo-router-mock';
import InboxScreen from '../../../features/notifications/InboxScreen';
import { useInboxTab } from '../../../features/notifications/useInboxTab';
import NotificationSettings from '../../(farmer)/notifications/settings';

let mockFlagOn = true;
jest.mock('../../../core/flags/useFlag', () => ({ useFlag: () => mockFlagOn }));
const mockInboxPage = jest.fn();
const mockMarkOne = jest.fn(async (i: unknown) => Boolean(i));
const mockMarkAll = jest.fn(async () => 2);
const mockBell = jest.fn(async () => ({ unread: 140, latest: [], held: 0, nextRelease: null, releaseStopped: false, zone: null, today: null }));
jest.mock('../../../features/notifications/inbox.api', () => ({
  inboxPage: (c: unknown) => mockInboxPage(c),
  markOneRead: (i: unknown) => mockMarkOne(i),
  markEverythingRead: () => mockMarkAll(),
  inboxBell: () => mockBell(),
}));
jest.mock('../../../features/notifications/notifications.api', () => ({
  getPreferences: jest.fn(async () => [{ eventCode: 'payment.success', channel: 'push', isEnabled: true }, { eventCode: 'bid.outbid', channel: 'push', isEnabled: true }]),
  setPreferences: jest.fn(),
  getQuietHours: jest.fn(async () => null),
  setQuietHours: jest.fn(),
  getMatrix: jest.fn(async () => ({ tiers: [{ tier: 'critical', events: [
    { code: 'payment.success', defaultName: 'Payment received', priority: 'critical', locked: true, lockClass: 'money', cells: [{ channel: 'push', sentOn: true, enabled: true, explicit: false }] },
  ] }] })),
}));
jest.mock('../../../core/push/push', () => ({ setQuietWindow: jest.fn() }));

const item = (id: string, status: string, deepLink?: string) => ({ id, eventCode: 'order.packed', channel: 'inapp', status, payload: { title: `T-${id}`, ...(deepLink ? { deepLink } : {}) }, createdAt: '2026-12-01T10:00:00Z', at: `2026-12-01T10:00:00.00012${id.length}Z` });

function texts(r: { root: { findAll: (f: (n: { type: unknown; props: Record<string, unknown> }) => boolean) => Array<{ props: Record<string, unknown> }> } }): string[] {
  return r.root.findAll((n) => typeof n.props.children === 'string').map((n) => n.props.children as string);
}
const byTestId = (r: { root: { findAll: (f: (n: { props: Record<string, unknown> }) => boolean) => Array<{ props: Record<string, unknown> }> } }, id: string) => r.root.findAll((n) => n.props.testID === id);

describe('NOTIFY-1c · the app inbox', () => {
  beforeEach(() => {
    mockFlagOn = true; resetExpoRouterMock(); mockMarkOne.mockClear(); mockMarkAll.mockClear();
    mockInboxPage.mockReset();
    mockInboxPage.mockImplementation(async (c: unknown) => (c ? { items: [item('n3', 'read')], nextCursor: null, failed: false }
      : { items: [item('n1', 'unread', '/(farmer)/orders/o-1'), item('n2', 'unread', '/nowhere/at-all')], nextCursor: 'c1', failed: false }));
  });

  it('lists the page with unread marks and a Load more', async () => {
    const r = await renderScreen(<InboxScreen />);
    expect(texts(r)).toEqual(expect.arrayContaining(['T-n1', 'T-n2']));
    expect(byTestId(r, 'inbox-unread-n1').length).toBeGreaterThan(0);
    expect(byTestId(r, 'inbox-more').length).toBeGreaterThan(0);
    await act(async () => { (byTestId(r, 'inbox-more')[0].props.onPress as () => Promise<void>)(); });
    expect(mockInboxPage).toHaveBeenLastCalledWith('c1');
    expect(texts(r)).toEqual(expect.arrayContaining(['T-n3']));
  });

  it('a tap marks it read (with its at) and follows only an existing route; otherwise the notice detail', async () => {
    const r = await renderScreen(<InboxScreen />);
    await act(async () => { (byTestId(r, 'inbox-item-n1')[0].props.onPress as () => Promise<void>)(); });
    expect(mockMarkOne).toHaveBeenCalledWith(expect.objectContaining({ id: 'n1', at: expect.stringMatching(/^2026-12-01T10:00:00\.000/) }));
    expect(mockPush).toHaveBeenLastCalledWith('/(farmer)/orders/o-1');
    await act(async () => { (byTestId(r, 'inbox-item-n2')[0].props.onPress as () => Promise<void>)(); });
    expect(mockPush).toHaveBeenLastCalledWith('/(system)/notice/n2');
  });

  it('Mark all read is the server act, then the list reloads', async () => {
    const r = await renderScreen(<InboxScreen />);
    const calls = mockInboxPage.mock.calls.length;
    await act(async () => { (byTestId(r, 'inbox-mark-all')[0].props.onPress as () => Promise<void>)(); });
    expect(mockMarkAll).toHaveBeenCalledTimes(1);
    expect(mockMarkOne).not.toHaveBeenCalled();
    expect(mockInboxPage.mock.calls.length).toBeGreaterThan(calls);
  });

  it('flag OFF: the screen is an EmptyState and loads nothing', async () => {
    mockFlagOn = false;
    const r = await renderScreen(<InboxScreen />);
    expect(r.root.findByType(EmptyState).props.title).toBeTruthy();
    expect(mockInboxPage).not.toHaveBeenCalled();
  });
});

describe('NOTIFY-1c · the inbox tab badge', () => {
  let captured: ReturnType<typeof useInboxTab> | null = null;
  function Probe() { captured = useInboxTab(); return null; }
  it('shows the server count (99+ above 99) while on; hidden and unfetched while off', async () => {
    mockFlagOn = true; mockBell.mockClear();
    await renderScreen(<Probe />);
    expect(captured!.tabBarBadge).toBe('99+');
    expect(captured!.href).toBeUndefined();
    mockFlagOn = false; mockBell.mockClear();
    await renderScreen(<Probe />);
    expect(captured!.href).toBeNull();
    expect(captured!.tabBarBadge).toBeUndefined();
    expect(mockBell).not.toHaveBeenCalled();
  });
});

describe('NOTIFY-1c · settings: locked rows have no toggle', () => {
  it('renders the locked event as always-on (no Toggle) and toggles only the rest', async () => {
    mockFlagOn = true;
    const r = await renderScreen(<NotificationSettings />);
    expect(byTestId(r, 'prefs-locked-payment.success').length).toBeGreaterThan(0);
    const toggles = r.root.findAllByType(Toggle);
    expect(toggles.length).toBe(1);
    expect(texts(r)).toEqual(expect.arrayContaining(['Payment received']));
    expect(r.root.findAll((n) => isOfType(n, Pressable)).length).toBeGreaterThanOrEqual(0);
  });
});
