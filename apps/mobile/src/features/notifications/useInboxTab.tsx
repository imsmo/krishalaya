// apps/mobile/src/features/notifications/useInboxTab.tsx · PC-56 NOTIFY-1c (founder D-13) · the inbox TAB of a role group's tab bar: its
// title, icon and unread BADGE (the server's count, `bell().unread`), refreshed when the app comes to the front and every 60 s while it is.
// With `mobile_inbox` OFF the tab is hidden (`href: null`) and nothing is fetched. Called at the TOP of each layout (rules of hooks).
import React, { useEffect, useState } from 'react';
import { AppState, Text } from 'react-native';
import { useFlag } from '../../core/flags/useFlag';
import { useTranslation } from '../../core/i18n/useTranslation';
import { badgeText, INBOX_FLAG } from './inbox-model';
import { inboxBell } from './inbox.api';

export const INBOX_POLL_MS = 60_000;

export function useInboxTab(): { title: string; href?: null; tabBarBadge?: string; tabBarIcon: (p: { focused: boolean }) => React.ReactElement } {
  const on = useFlag(INBOX_FLAG);
  const { t } = useTranslation();
  const [unread, setUnread] = useState<number | null>(null);
  useEffect(() => {
    if (!on) { setUnread(null); return undefined; }
    let alive = true;
    const pull = async () => { const b = await inboxBell(); if (alive) setUnread(b ? b.unread : null); };
    void pull();
    const timer = setInterval(() => { if (AppState.currentState === 'active') void pull(); }, INBOX_POLL_MS);
    const sub = AppState.addEventListener('change', (s) => { if (s === 'active') void pull(); });
    return () => { alive = false; clearInterval(timer); sub.remove(); };
  }, [on]);
  const tabBarIcon = ({ focused }: { focused: boolean }) => (
    <Text style={{ fontSize: 22, opacity: focused ? 1 : 0.5 }} accessibilityElementsHidden importantForAccessibility="no">🔔</Text>
  );
  return on ? { title: t('inbox.tab'), tabBarBadge: badgeText(unread), tabBarIcon } : { title: t('inbox.tab'), href: null, tabBarIcon };
}
