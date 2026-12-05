// apps/mobile/src/app/(system)/notice/[id].tsx · PC-56 NOTIFY-1c (founder D-13) · one notice's own detail — where an inbox tap lands when the
// notice has no in-app route this build knows. Reachable from every role group ((system) is a stack above them). Behind `mobile_inbox`.
// The text is the server's rendered, localised payload; reading it marks it read (server-side, keyed).
import React, { useEffect, useState } from 'react';
import { Text, StyleSheet } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import type { NotificationItem } from '@krishalaya/sdk-js/mobile';
import { Card, EmptyState, ScreenScaffold, SkeletonCard, color, font, space } from '@krishalaya/ui-native';
import { useTranslation } from '../../../core/i18n/useTranslation';
import { useFlag } from '../../../core/flags/useFlag';
import { presentNotification } from '../../../features/notifications/present';
import { INBOX_FLAG } from '../../../features/notifications/inbox-model';
import { inboxPage, markOneRead } from '../../../features/notifications/inbox.api';

export default function NoticeDetail() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { t } = useTranslation();
  const on = useFlag(INBOX_FLAG);
  const [item, setItem] = useState<NotificationItem | null>(null);
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    if (!on || !id) { setLoading(false); return; }
    let alive = true;
    (async () => {
      // the inbox has no GET-by-id; the newest pages hold what a tap can reach
      let cursor: string | null = null; let found: NotificationItem | null = null;
      for (let i = 0; i < 3 && !found; i++) {
        const p = await inboxPage(cursor);
        found = p.items.find((n) => n.id === id) ?? null;
        cursor = p.nextCursor; if (!cursor) break;
      }
      if (!alive) return;
      setItem(found); setLoading(false);
      if (found && found.status !== 'read') void markOneRead(found);
    })();
    return () => { alive = false; };
  }, [on, id]);

  if (!on) return <ScreenScaffold title={t('inbox.title')}><EmptyState title={t('inbox.unavailable')} /></ScreenScaffold>;
  if (loading) return <ScreenScaffold title={t('inbox.title')}><SkeletonCard lines={3} /></ScreenScaffold>;
  if (!item) return <ScreenScaffold title={t('inbox.title')}><EmptyState title={t('inbox.notFound')} /></ScreenScaffold>;
  const p = presentNotification(item);
  return (
    <ScreenScaffold title={t('inbox.detailTitle')}>
      <Card>
        <Text style={styles.title}>{p.title}</Text>
        {p.body ? <Text style={styles.body}>{p.body}</Text> : null}
        {p.ref ? <Text style={styles.ref}>{p.ref}</Text> : null}
      </Card>
    </ScreenScaffold>
  );
}

const styles = StyleSheet.create({
  title: { fontFamily: font.display, fontSize: font.size.lg, fontWeight: font.weight.bold, color: color.ink900 },
  body: { fontFamily: font.body, fontSize: font.size.md, color: color.ink700, marginTop: space[2] },
  ref: { fontFamily: font.body, fontSize: font.size.sm, color: color.ink500, marginTop: space[2] },
});
