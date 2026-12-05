// apps/mobile/src/features/notifications/inbox.api.ts · PC-56 NOTIFY-1c (founder D-13) · the app inbox's data layer (every role group).
// The SERVER computes every count (bell → unread, capped) and owns read state: mark-read carries the item's `at` (one partition) and the
// tap's Idempotency-Key; mark-ALL-read is the server's own act (`POST notifications/read-all`), not a loop over the loaded page.
// Degrade-never-die: a failed read is an empty page / unknown count, never a crash.
import type { NotificationBell, NotificationItem } from '@krishalaya/sdk-js/mobile';
import { apiClient } from '../../core/api/client';
import { newId } from '../../core/util/ids';

export interface InboxPageView { items: NotificationItem[]; nextCursor: string | null; failed: boolean }

export async function inboxPage(cursor?: string | null): Promise<InboxPageView> {
  try {
    const p = await apiClient().notifications.inboxPage({ cursor: cursor ?? undefined, limit: 30 });
    return { items: p.items, nextCursor: p.nextCursor, failed: false };
  } catch { return { items: [], nextCursor: null, failed: true }; }
}
export async function inboxBell(): Promise<NotificationBell | null> {
  try { return await apiClient().notifications.bell(); } catch { return null; }
}
export async function markOneRead(item: Pick<NotificationItem, 'id' | 'createdAt'> & { at?: string }): Promise<boolean> {
  try { await apiClient().notifications.markRead(item.id, { at: item.at ?? item.createdAt, idempotencyKey: `inbox-read:${newId()}` }); return true; }
  catch { return false; }
}
export async function markEverythingRead(): Promise<number | null> {
  try { return (await apiClient().notifications.markAllRead(`inbox-read-all:${newId()}`)).marked; } catch { return null; }
}
