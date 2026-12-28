"use client";

import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { usePathname, useRouter } from "next/navigation";
import Link from "next/link";
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
} from "react";
import { PortalIcon } from "@/components/brand/portal-icon";
import type { components } from "@/lib/api/schema";
import { formatDateTime } from "@/lib/format";
import {
  NOTIFICATION_PAGE_SIZE as PAGE_SIZE,
  UNREAD_POLL_MS,
  nextNotificationOffset,
  noticeWords,
  unreadBadge,
  unreadNotices,
} from "@/lib/notifications/notification-feed";

type NotificationList = components["schemas"]["NotificationFeedListRead"];
type NotificationItem = components["schemas"]["NotificationFeedItemRead"];
type UnreadCount = components["schemas"]["NotificationUnreadCountRead"];
type Preferences = components["schemas"]["AdvertiserNotificationPreferenceRead"];

class NotificationRequestError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "NotificationRequestError";
  }
}

async function apiJson<T>(path: string, init?: RequestInit): Promise<T> {
  // Only a request with a JSON body declares one; the BFF boundary refuses a media
  // type on bodyless commands such as mark-read.
  const response = await fetch(path, {
    ...init,
    ...(init?.body !== undefined ? { headers: { "content-type": "application/json" } } : {}),
  });
  const body = (await response.json()) as T | { error?: { message?: string } };
  if (!response.ok) {
    throw new NotificationRequestError(
      response.status,
      "Couldn't update notifications. Try again.",
    );
  }
  return body as T;
}

function useDocumentVisible() {
  return useSyncExternalStore(
    (onChange) => {
      document.addEventListener("visibilitychange", onChange);
      return () => document.removeEventListener("visibilitychange", onChange);
    },
    () => document.visibilityState === "visible",
    () => true,
  );
}

function useNetworkOnline() {
  return useSyncExternalStore(
    (onChange) => {
      window.addEventListener("online", onChange);
      window.addEventListener("offline", onChange);
      return () => {
        window.removeEventListener("online", onChange);
        window.removeEventListener("offline", onChange);
      };
    },
    () => navigator.onLine,
    () => true,
  );
}

function NotificationItemRow({
  notification,
  onRead,
  onOpen,
}: {
  notification: NotificationItem;
  onRead: (id: string) => void;
  onOpen: () => void;
}) {
  const { title, campaign } = noticeWords(notification);
  const words = (
    <>
      <p className="text-sm font-medium">{title}</p>
      {campaign ? <p className="text-sm">{campaign}</p> : null}
      <p className="text-muted mt-1 text-sm">{notification.body}</p>
      <p className="text-faint mt-1 text-xs">{formatDateTime(notification.created_at)}</p>
    </>
  );
  return (
    <li className="border-edge flex items-start justify-between gap-3 border-b py-3 last:border-0">
      {notification.action_url ? (
        <Link
          href={notification.action_url}
          onClick={() => {
            if (!notification.read_at) onRead(notification.id);
            onOpen();
          }}
          className="flex min-w-0 flex-1 items-center gap-2 hover:underline"
        >
          <div className="min-w-0 flex-1">{words}</div>
          <PortalIcon name="right" className="text-muted size-5 shrink-0" />
        </Link>
      ) : (
        <div className="min-w-0 flex-1">{words}</div>
      )}
      {notification.read_at ? null : (
        <button
          type="button"
          onClick={() => onRead(notification.id)}
          className="text-amber -my-3 min-h-11 shrink-0 text-sm font-medium"
        >
          Mark read
        </button>
      )}
    </li>
  );
}

export function NotificationCenter({
  canManageAdvertiserPreferences = false,
  sessionScope = "anonymous",
  compact = false,
}: {
  canManageAdvertiserPreferences?: boolean;
  sessionScope?: string;
  compact?: boolean;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [phonePlacement, setPhonePlacement] = useState<{ top: number; right: number }>();
  const triggerRef = useRef<HTMLButtonElement>(null);
  // A notice opened on one page must not stay over the next page.
  const [shownPath, setShownPath] = useState(pathname);
  if (shownPath !== pathname) {
    setShownPath(pathname);
    setOpen(false);
  }
  // On a phone the panel is fixed to the viewport; place it just under its trigger,
  // right-aligned with it, and keep it inside the screen.
  useEffect(() => {
    if (!open) return;
    const place = () => {
      const trigger = triggerRef.current?.getBoundingClientRect();
      if (!trigger) return;
      const width = Math.min(384, window.innerWidth - 32);
      setPhonePlacement({
        top: Math.round(trigger.bottom + 8),
        right: Math.round(
          Math.max(16, Math.min(window.innerWidth - trigger.right, window.innerWidth - 16 - width)),
        ),
      });
    };
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [open]);
  const isVisible = useDocumentVisible();
  const isOnline = useNetworkOnline();
  const countKey = ["notifications", sessionScope, "unread-count"] as const;
  const listKey = ["notifications", sessionScope, "list"] as const;
  const preferenceKey = ["notifications", sessionScope, "preferences"] as const;
  const scopeKey = useMemo(() => ["notifications", sessionScope] as const, [sessionScope]);
  async function scopedApiJson<T>(path: string, init?: RequestInit): Promise<T> {
    try {
      return await apiJson<T>(path, init);
    } catch (error) {
      if (error instanceof NotificationRequestError && [401, 403].includes(error.status)) {
        router.replace("/login");
        router.refresh();
        queryClient.removeQueries({ queryKey: scopeKey });
      }
      throw error;
    }
  }
  const count = useQuery({
    queryKey: countKey,
    queryFn: () => scopedApiJson<UnreadCount>("/api/notifications/unread-count"),
    enabled: isVisible && isOnline,
    refetchInterval: isVisible && isOnline ? UNREAD_POLL_MS : false,
    refetchIntervalInBackground: false,
    retry: (failureCount, error) =>
      !(error instanceof NotificationRequestError && [401, 403].includes(error.status)) &&
      failureCount < 1,
  });
  const notifications = useInfiniteQuery({
    queryKey: listKey,
    queryFn: ({ pageParam }) =>
      scopedApiJson<NotificationList>(`/api/notifications?limit=${PAGE_SIZE}&offset=${pageParam}`),
    initialPageParam: 0,
    getNextPageParam: nextNotificationOffset,
    enabled: open && isOnline,
    retry: (failureCount, error) =>
      !(error instanceof NotificationRequestError && [401, 403].includes(error.status)) &&
      failureCount < 1,
  });
  const preferences = useQuery({
    queryKey: preferenceKey,
    queryFn: () => scopedApiJson<Preferences>("/api/advertiser/notification-preferences"),
    enabled: open && canManageAdvertiserPreferences && isOnline,
    retry: (failureCount, error) =>
      !(error instanceof NotificationRequestError && [401, 403].includes(error.status)) &&
      failureCount < 1,
  });
  const invalidateNotifications = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: countKey }),
      queryClient.invalidateQueries({ queryKey: listKey }),
    ]);
  const markRead = useMutation({
    mutationFn: (id: string) =>
      scopedApiJson<NotificationItem>(`/api/notifications/${id}/read`, { method: "POST" }),
    onSuccess: invalidateNotifications,
  });
  const markAllRead = useMutation({
    mutationFn: () => scopedApiJson<UnreadCount>("/api/notifications/read-all", { method: "POST" }),
    onSuccess: invalidateNotifications,
  });
  const updatePreferences = useMutation({
    mutationFn: (transactional_email_enabled: boolean) =>
      scopedApiJson<Preferences>("/api/advertiser/notification-preferences", {
        method: "PATCH",
        body: JSON.stringify({ transactional_email_enabled }),
      }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: preferenceKey }),
  });
  useEffect(() => {
    if (isOnline) return;
    void queryClient.cancelQueries({ queryKey: scopeKey });
    queryClient.removeQueries({ queryKey: scopeKey });
  }, [isOnline, queryClient, scopeKey]);
  useEffect(
    () => () => {
      queryClient.removeQueries({ queryKey: scopeKey });
    },
    [queryClient, scopeKey],
  );
  // Cached data stays visible during a background refetch so the badge and list
  // do not flicker on every poll; errors and offline still hide it (and offline
  // purges the cache above).
  const unread = isOnline && !count.isError ? (count.data?.unread_count ?? 0) : 0;
  const loadedPages = isOnline && !notifications.isError ? notifications.data?.pages : undefined;
  // Newer notices can shift offsets between pages; show each notice once.
  const shownItems = loadedPages ? unreadNotices(loadedPages) : undefined;
  // The badge counts notices the loaded list doesn't have: read the list again, once for each
  // new count.
  const behind = Boolean(shownItems && !shownItems.length && unread > 0);
  const catchingUp =
    notifications.isFetching ||
    count.isFetching ||
    notifications.dataUpdatedAt < count.dataUpdatedAt;
  const { refetch } = notifications;
  useEffect(() => {
    if (behind) void refetch();
  }, [behind, count.dataUpdatedAt, refetch]);
  const showPreferences: Preferences | undefined =
    isOnline && !preferences.isError ? preferences.data : undefined;

  return (
    <div className="relative">
      <button
        ref={triggerRef}
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        aria-controls="notification-centre"
        aria-label={compact ? `Notifications${unread > 0 ? `, ${unread} unread` : ""}` : undefined}
        className={
          compact
            ? "text-muted hover:text-ink relative inline-flex min-h-11 min-w-11 items-center justify-center rounded px-2 text-sm font-medium whitespace-nowrap transition-colors"
            : "text-muted hover:text-ink relative rounded px-2 py-1 text-sm font-medium transition-colors"
        }
      >
        {compact ? (
          <svg
            aria-hidden="true"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.75"
            strokeLinecap="round"
            strokeLinejoin="round"
            className="size-5"
          >
            <path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9" />
            <path d="M10 21h4" />
          </svg>
        ) : (
          "Notifications"
        )}
        {unreadBadge(unread) ? (
          <span className="bg-amber text-bg ml-1.5 inline-flex min-w-4 justify-center rounded-full px-1 text-[10px] font-bold">
            {unreadBadge(unread)}
          </span>
        ) : null}
      </button>
      {open ? (
        <section
          id="notification-centre"
          aria-label="Notifications"
          style={
            phonePlacement
              ? ({
                  "--notification-top": `${phonePlacement.top}px`,
                  "--notification-right": `${phonePlacement.right}px`,
                } as CSSProperties)
              : undefined
          }
          className="border-edge bg-panel fixed top-[var(--notification-top,3.5rem)] right-[var(--notification-right,1rem)] z-50 max-h-[calc(100dvh-var(--notification-top,3.5rem)-1rem)] w-[min(24rem,calc(100vw-2rem))] overflow-y-auto rounded-lg border p-4 font-sans tracking-normal whitespace-normal normal-case shadow-xl sm:absolute sm:top-full sm:right-0 sm:mt-2 sm:max-h-[min(36rem,calc(100dvh-6rem))]"
        >
          <div className="flex items-center justify-between gap-3">
            <h2 className="text-base font-semibold">Notifications</h2>
            <div className="flex items-center gap-3">
              {unread > 0 || markAllRead.isPending ? (
                <button
                  type="button"
                  onClick={() => markAllRead.mutate()}
                  disabled={!isOnline || markAllRead.isPending}
                  className="text-amber disabled:text-faint min-h-11 text-sm font-medium"
                >
                  Mark all read
                </button>
              ) : null}
              <button
                type="button"
                aria-label="Close notification panel"
                onClick={() => {
                  setOpen(false);
                  triggerRef.current?.focus();
                }}
                className="text-muted hover:text-ink -mr-2 flex size-11 shrink-0 items-center justify-center rounded"
              >
                <PortalIcon name="close" className="size-5" />
              </button>
            </div>
          </div>
          {markRead.isError ? (
            <div
              role="alert"
              aria-live="polite"
              className="border-coral/40 bg-coral/10 text-coral mt-3 flex items-center justify-between gap-3 rounded border px-3 py-2 text-sm"
            >
              <span>Couldn&apos;t mark it read.</span>
              <button
                type="button"
                disabled={!isOnline}
                className="shrink-0 underline underline-offset-2"
                onClick={() => {
                  if (markRead.variables) markRead.mutate(markRead.variables);
                }}
              >
                Try again
              </button>
            </div>
          ) : null}
          {markAllRead.isError ? (
            <div
              role="alert"
              aria-live="polite"
              className="border-coral/40 bg-coral/10 text-coral mt-3 flex items-center justify-between gap-3 rounded border px-3 py-2 text-sm"
            >
              <span>Couldn&apos;t mark them read.</span>
              <button
                type="button"
                disabled={!isOnline}
                className="shrink-0 underline underline-offset-2"
                onClick={() => markAllRead.mutate()}
              >
                Try again
              </button>
            </div>
          ) : null}
          {!isOnline ? (
            <p role="alert" className="py-4 text-sm">
              You&apos;re offline. Reconnect to see your notifications.
            </p>
          ) : notifications.isError || (behind && !catchingUp) ? (
            <p role="alert" className="py-4 text-sm">
              Your notifications couldn&apos;t be loaded.{" "}
              <button
                type="button"
                onClick={() => void notifications.refetch()}
                className="text-amber font-medium underline underline-offset-2"
              >
                Try again
              </button>
            </p>
          ) : !shownItems || behind ? (
            <p className="text-muted py-4 text-sm">Loading notifications…</p>
          ) : !shownItems.length ? (
            <p className="text-muted py-4 text-sm">No new notifications.</p>
          ) : null}
          {shownItems?.length ? (
            <>
              <ul className="mt-2">
                {shownItems.map((notification) => (
                  <NotificationItemRow
                    key={notification.id}
                    notification={notification}
                    onRead={(id) => markRead.mutate(id)}
                    onOpen={() => setOpen(false)}
                  />
                ))}
              </ul>
              {notifications.hasNextPage ? (
                <div className="border-edge flex items-center justify-between gap-3 border-t pt-2">
                  <p className="text-faint text-xs">Mark all read includes older ones</p>
                  <button
                    type="button"
                    onClick={() => void notifications.fetchNextPage()}
                    disabled={!isOnline || notifications.isFetchingNextPage}
                    className="text-amber disabled:text-faint min-h-11 shrink-0 text-sm font-medium"
                  >
                    {notifications.isFetchingNextPage ? "Loading…" : "Show older"}
                  </button>
                </div>
              ) : null}
            </>
          ) : null}
          {canManageAdvertiserPreferences ? (
            <div className="border-edge mt-3 border-t pt-3">
              {showPreferences ? (
                <label className="flex min-h-11 items-center justify-between gap-3 text-sm">
                  <span>
                    Send updates by email too
                    <span className="text-muted block">For everyone in your company</span>
                  </span>
                  <input
                    type="checkbox"
                    className="accent-amber size-5"
                    checked={showPreferences.transactional_email_enabled}
                    disabled={preferences.isFetching || updatePreferences.isPending}
                    aria-describedby={
                      updatePreferences.isError ? "notification-preference-error" : undefined
                    }
                    onChange={(event) => updatePreferences.mutate(event.target.checked)}
                  />
                </label>
              ) : preferences.isLoading ? (
                <p className="text-muted text-sm">Loading your email setting…</p>
              ) : isOnline ? (
                <p className="text-sm">Your email setting couldn&apos;t be loaded.</p>
              ) : null}
              {updatePreferences.isError ? (
                <div
                  id="notification-preference-error"
                  role="alert"
                  aria-live="polite"
                  className="border-coral/40 bg-coral/10 text-coral mt-2 flex items-center justify-between gap-3 rounded border px-3 py-2 text-sm"
                >
                  <span>Couldn&apos;t save your email setting.</span>
                  <button
                    type="button"
                    disabled={!isOnline}
                    className="shrink-0 underline underline-offset-2"
                    onClick={() => {
                      if (typeof updatePreferences.variables === "boolean") {
                        updatePreferences.mutate(updatePreferences.variables);
                      }
                    }}
                  >
                    Try again
                  </button>
                </div>
              ) : null}
            </div>
          ) : null}
        </section>
      ) : null}
    </div>
  );
}
