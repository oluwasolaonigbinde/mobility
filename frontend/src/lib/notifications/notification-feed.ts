import type { components } from "@/lib/api/schema";

/**
 * The notification bell's paging and list rules, shared by the website's
 * `NotificationCenter` and the driver app. No framework imports, so the website
 * and the driver app share it.
 */

type NotificationList = components["schemas"]["NotificationFeedListRead"];
type NotificationItem = components["schemas"]["NotificationFeedItemRead"];

export const NOTIFICATION_PAGE_SIZE = 20;
/** The unread count is asked again this often while the page or app is on screen. */
export const UNREAD_POLL_MS = 45_000;

/** The next page's offset, or undefined once every notice is loaded. */
export function nextNotificationOffset(last: NotificationList): number | undefined {
  const next = last.offset + last.items.length;
  return last.items.length > 0 && next < last.total ? next : undefined;
}

/** Unread notices across the loaded pages; newer notices can shift offsets, so each shows once. */
export function unreadNotices(pages: readonly NotificationList[]): NotificationItem[] {
  return [
    ...new Map(
      pages
        .flatMap((page) => page.items)
        .filter((item) => !item.read_at)
        .map((item) => [item.id, item]),
    ).values(),
  ];
}

/** The badge: nothing at zero, the count up to 99, then "99+". */
export function unreadBadge(unread: number): string | null {
  if (unread <= 0) return null;
  return unread > 99 ? "99+" : String(unread);
}

/**
 * The feed starts a title with its campaign's name and a dot. On screen the name gets its own
 * line, or none when the text below already says it.
 */
export function noticeWords({
  title,
  body,
  campaign_name: campaign,
}: Pick<NotificationItem, "title" | "body" | "campaign_name">) {
  const prefix = `${campaign} · `;
  if (!campaign || !title.startsWith(prefix)) return { title };
  return {
    title: title.slice(prefix.length),
    campaign: body.includes(campaign) ? undefined : campaign,
  };
}
