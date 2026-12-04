// apps/mobile/src/app/(dairy)/_layout.tsx · the dairy-farmer role's bottom-tab navigator (PC-50 W10-2):
// Home / Diary / Bills / D2C / Rates (the D2C tab shipped in PC-55 B6 on W54-5). Auth-gated + behind the `dairy` kill-switch (Law 10). This persona is a TRUST
// MIRROR — the farmer READS what the cooperative recorded and settled; recording happens at the MCC counter.
import React from 'react';
import { Redirect, Tabs } from 'expo-router';
import { Text, View } from 'react-native';
import { color, EmptyState } from '@krishalaya/ui-native';
import { useAuth } from '../../core/auth/auth.store';
import { useTranslation } from '../../core/i18n/useTranslation';
import { useFlag } from '../../core/flags/useFlag';
import { useInboxTab } from '../../features/notifications/useInboxTab';

function Icon({ glyph, focused }: { glyph: string; focused: boolean }) {
  return <Text style={{ fontSize: 22, opacity: focused ? 1 : 0.5 }} accessibilityElementsHidden importantForAccessibility="no">{glyph}</Text>;
}

export default function DairyTabsLayout() {
  const { state } = useAuth();
  const { t } = useTranslation();
  const on = useFlag('dairy');
  const inboxTab = useInboxTab(); // PC-56 NOTIFY-1c (D-13) · the inbox tab + the server's unread badge (hidden while `mobile_inbox` is off)
  if (state.status === 'anonymous') return <Redirect href="/(auth)/welcome" />;
  if (!on) return <View style={{ flex: 1, backgroundColor: color.page, justifyContent: 'center' }}><EmptyState title={t('common.unavailable')} /></View>;

  return (
    <Tabs screenOptions={{ headerShown: false, tabBarActiveTintColor: color.primary600 }}>
      <Tabs.Screen name="home" options={{ title: t('dairyapp.tab.home'), tabBarIcon: ({ focused }) => <Icon glyph="🏠" focused={focused} /> }} />
      <Tabs.Screen name="diary" options={{ title: t('dairyapp.tab.diary'), tabBarIcon: ({ focused }) => <Icon glyph="🥛" focused={focused} /> }} />
      <Tabs.Screen name="bills/index" options={{ title: t('dairyapp.tab.bills'), tabBarIcon: ({ focused }) => <Icon glyph="🧾" focused={focused} /> }} />
      <Tabs.Screen name="d2c" options={{ title: t('dairyapp.tab.d2c'), tabBarIcon: ({ focused }) => <Icon glyph="🏠" focused={focused} /> }} />
      <Tabs.Screen name="rates" options={{ title: t('dairyapp.tab.rates'), tabBarIcon: ({ focused }) => <Icon glyph="📈" focused={focused} /> }} />
      <Tabs.Screen name="bills/[id]" options={{ href: null }} />
      <Tabs.Screen name="inbox" options={inboxTab} />
    </Tabs>
  );
}
