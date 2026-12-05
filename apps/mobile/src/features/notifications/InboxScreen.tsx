// apps/mobile/src/features/notifications/InboxScreen.tsx · PC-56 NOTIFY-1c (founder D-13) · THE APP INBOX, one copy for every role group
// (each group's `inbox.tsx` route renders this). Behind `mobile_inbox` (server row, default OFF — the FLAGS-2 kill-switch).
//   • a PAGED list (keyset, "Load more" with the server's cursor) of the person's in-app notices, unread ones marked;
//   • tap → mark that one read (its `at`, a fresh Idempotency-Key) → deep-link ONLY to a route this build has, otherwise the notice's own
//     detail (inbox-model.inboxTarget);
//   • "Mark all read" is the SERVER's act (POST notifications/read-all), then the list reloads — counts are always the server's.
// Every string through i18n; the title/body are the server's rendered, localised payload.
import React, { useCallback, useState } from 'react';
import { View, Text, FlatList, Pressable, StyleSheet, RefreshControl } from 'react-native';
import { useRouter, useFocusEffect } from 'expo-router';
import type { NotificationItem } from '@krishalaya/sdk-js/mobile';
import { Card, EmptyState, ScreenScaffold, SkeletonCard, color, font, space, radius } from '@krishalaya/ui-native';
import { useTranslation } from '../../core/i18n/useTranslation';
import { useFlag } from '../../core/flags/useFlag';
import { presentNotification } from './present';
import { inboxTarget, INBOX_FLAG } from './inbox-model';
import { inboxPage, markEverythingRead, markOneRead } from './inbox.api';

export default function InboxScreen() {
  const router = useRouter();
  const { t } = useTranslation();
  const on = useFlag(INBOX_FLAG);
  const [items, setItems] = useState<NotificationItem[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const p = await inboxPage(null);
    setItems(p.items); setCursor(p.nextCursor); setFailed(p.failed); setLoading(false);
  }, []);
  useFocusEffect(useCallback(() => { if (on) { setLoading(true); void load(); } }, [on, load]));

  if (!on) return <ScreenScaffold title={t('inbox.title')}><EmptyState title={t('inbox.unavailable')} /></ScreenScaffold>;

  const more = async () => {
    if (!cursor || busy) return;
    setBusy(true);
    try { const p = await inboxPage(cursor); setItems((prev) => [...prev, ...p.items]); setCursor(p.nextCursor); } finally { setBusy(false); }
  };
  const open = async (n: NotificationItem) => {
    if (n.status !== 'read') {
      setItems((prev) => prev.map((x) => (x.id === n.id ? { ...x, status: 'read' } : x)));
      void markOneRead(n);
    }
    router.push(inboxTarget(n) as never);
  };
  const markAll = async () => {
    setBusy(true);
    try { await markEverythingRead(); await load(); } finally { setBusy(false); }
  };
  const anyUnread = items.some((n) => n.status !== 'read');

  return (
    <ScreenScaffold title={t('inbox.title')} scroll={false}>
      {anyUnread ? (
        <Pressable onPress={markAll} disabled={busy} hitSlop={8} accessibilityRole="button" testID="inbox-mark-all" style={styles.markAllWrap}>
          <Text style={styles.markAll}>{t('inbox.markAllRead')}</Text>
        </Pressable>
      ) : null}
      {loading ? <View style={{ gap: space[3] }}><SkeletonCard lines={2} /><SkeletonCard lines={2} /></View> : failed && items.length === 0 ? (
        <EmptyState title={t('inbox.error')} actionLabel={t('common.retry')} onAction={() => { setLoading(true); void load(); }} />
      ) : (
        <FlatList
          data={items}
          keyExtractor={(n) => n.id}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={async () => { setRefreshing(true); try { await load(); } finally { setRefreshing(false); } }} tintColor={color.primary600} />}
          ItemSeparatorComponent={() => <View style={{ height: space[2] }} />}
          ListEmptyComponent={<EmptyState title={t('inbox.empty')} />}
          ListFooterComponent={cursor ? (
            <Pressable onPress={more} disabled={busy} accessibilityRole="button" testID="inbox-more" style={styles.moreWrap}><Text style={styles.markAll}>{t('inbox.more')}</Text></Pressable>
          ) : undefined}
          renderItem={({ item }) => {
            const p = presentNotification(item);
            return (
              <Card onPress={() => open(item)} accessibilityLabel={p.unread ? t('inbox.unreadLabel', { title: p.title }) : p.title} testID={`inbox-item-${item.id}`}>
                <View style={styles.row}>
                  {p.unread ? <View style={styles.dot} testID={`inbox-unread-${item.id}`} /> : <View style={styles.dotSpacer} />}
                  <View style={{ flex: 1 }}>
                    <Text style={[styles.title, p.unread && styles.titleUnread]} numberOfLines={2}>{p.title}</Text>
                    {p.body ? <Text style={styles.body} numberOfLines={3}>{p.body}</Text> : null}
                  </View>
                </View>
              </Card>
            );
          }}
        />
      )}
    </ScreenScaffold>
  );
}

const styles = StyleSheet.create({
  markAllWrap: { alignSelf: 'flex-end', marginBottom: space[3] },
  markAll: { fontFamily: font.body, fontSize: font.size.sm, fontWeight: font.weight.semibold, color: color.primary700 },
  moreWrap: { alignItems: 'center', paddingVertical: space[4] },
  row: { flexDirection: 'row', alignItems: 'flex-start', gap: space[3] },
  dot: { width: 10, height: 10, borderRadius: radius.pill, backgroundColor: color.primary600, marginTop: 6 },
  dotSpacer: { width: 10 },
  title: { fontFamily: font.body, fontSize: font.size.md, color: color.ink700 },
  titleUnread: { fontWeight: font.weight.bold, color: color.ink900 },
  body: { fontFamily: font.body, fontSize: font.size.sm, color: color.ink500, marginTop: 2 },
});
