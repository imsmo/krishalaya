// apps/mobile/src/features/notifications/inbox-model.ts · PC-56 NOTIFY-1c (founder D-13) · the app inbox's PURE rules. No React → unit-tested.
//   • the unread BADGE is the server's count (`bell().unread`, capped at 100 by the server) — never counted on the phone; 0 → no badge,
//     over 99 → "99+";
//   • a tap DEEP-LINKS only to a route that EXISTS in this build (KNOWN_ROUTES, generated from src/app and pinned by a test against the
//     file system); anything else — an external URL, a web-only path, a route this build does not have — opens the notice's own detail;
//   • the role groups that carry the inbox tab.
import { KNOWN_ROUTES } from './known-routes';

export const INBOX_FLAG = 'mobile_inbox' as const;
/** Every mobile role group with a tab bar carries the inbox (D-13: "every mobile role group"). */
export const INBOX_ROLE_GROUPS = ['ambassador', 'buyer', 'dairy', 'delivery', 'equipment', 'farmer', 'mcc', 'owner', 'pashupalak', 'store', 'vet', 'worker'] as const;
export type InboxRoleGroup = (typeof INBOX_ROLE_GROUPS)[number];

/** The tab badge: undefined (no badge) when nothing is unread or the count is unknown; "99+" above 99. */
export function badgeText(unread: number | null | undefined): string | undefined {
  if (typeof unread !== 'number' || !Number.isFinite(unread) || unread <= 0) return undefined;
  return unread > 99 ? '99+' : String(Math.floor(unread));
}

const GROUP = /^\(.+\)$/;
const splitPath = (p: string) => p.split('/').filter(Boolean);
const stripGroups = (segs: string[]) => segs.filter((s) => !GROUP.test(s));

function segMatch(pattern: string[], path: string[]): boolean {
  for (let i = 0; i < pattern.length; i++) {
    const p = pattern[i];
    if (p.startsWith('[...')) return path.length > i;           // a catch-all needs at least one segment
    if (i >= path.length) return false;
    if (p.startsWith('[') && p.endsWith(']')) { if (!/^[A-Za-z0-9._~-]{1,128}$/.test(path[i])) return false; continue; }
    if (p !== path[i]) return false;
  }
  return pattern.length === path.length;
}

/** Does an in-app path name a route this build has? Groups are optional in the path (expo-router resolves `/orders/1` through any group). */
export function routeExists(path: string, routes: readonly string[] = KNOWN_ROUTES): boolean {
  const clean = path.split(/[?#]/)[0];
  if (!clean.startsWith('/') || clean.startsWith('//')) return false;
  const segs = splitPath(clean);
  if (segs.some((s) => s === '..' || s === '.')) return false;
  const withGroups = segs.some((s) => GROUP.test(s));
  for (const r of routes) {
    const pat = splitPath(r);
    if (withGroups ? segMatch(pat, segs) : segMatch(stripGroups(pat), segs)) return true;
  }
  return false;
}

/** Where a tap on an inbox item goes: the server's in-app deep link when this build has that route, else the notice's own detail. */
export function inboxTarget(item: { id: string; payload?: Record<string, unknown> | null }, routes: readonly string[] = KNOWN_ROUTES): string {
  const p = item.payload ?? {};
  const raw = [p.deepLink, p.link, p.url].find((v) => typeof v === 'string' && v.trim().length > 0) as string | undefined;
  const link = raw?.trim() ?? '';
  if (link && routeExists(link, routes)) return link;
  return `/(system)/notice/${encodeURIComponent(item.id)}`;
}
