import { useNetworkState } from "expo-network";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { AppState } from "react-native";
import type { components } from "@web/lib/api/schema";
import {
  NOTIFICATION_PAGE_SIZE,
  UNREAD_POLL_MS,
  nextNotificationOffset,
  unreadNotices,
} from "@web/lib/notifications/notification-feed";
import type { ApiClient } from "../api/client";

type NotificationList = components["schemas"]["NotificationFeedListRead"];
type NotificationItem = components["schemas"]["NotificationFeedItemRead"];

/**
 * The website's `NotificationCenter` data rules (`components/notifications/
 * notification-center.tsx`) for the app, with the paging and list rules imported from
 * `lib/notifications/notification-feed.ts`:
 *
 * - The unread count is read when the app comes on screen and then every 45 seconds,
 *   only while the app is open in the foreground, online and signed in. No push.
 * - The list is read only while the panel is open, a page at a time; it shows unread
 *   notices only, each once.
 * - Mark read and Mark all read read the count and the list again after a success; a
 *   failure keeps its own alert with a retry.
 * - Offline, everything loaded is dropped and nothing is sent; a failed read shows no
 *   count. Each failed read is tried once more, as the website's retry is.
 */

function useAppActive(): boolean {
  return useSyncExternalStore(
    (onChange) => {
      const subscription = AppState.addEventListener("change", onChange);
      return () => subscription.remove();
    },
    () => AppState.currentState === "active",
  );
}

async function once<T>(call: () => Promise<{ data?: T }>): Promise<T> {
  const { data } = await call();
  if (data === undefined) throw new Error("Notification API returned an empty response");
  return data;
}

/** One retry after a failure, then give up. */
async function withRetry<T>(call: () => Promise<{ data?: T }>): Promise<T> {
  try {
    return await once(call);
  } catch {
    return once(call);
  }
}

type ListState =
  | { state: "idle" }
  | { state: "loading" }
  | { state: "error" }
  | { state: "ready"; pages: NotificationList[] };

export interface NotificationFeed {
  online: boolean;
  unread: number;
  list: ListState;
  items: NotificationItem[] | undefined;
  /** Reads the list again after it failed. */
  reloadList: () => void;
  hasMore: boolean;
  loadingMore: boolean;
  loadMore: () => void;
  markRead: (id: string) => void;
  markReadFailed: boolean;
  retryMarkRead: () => void;
  markAllRead: () => void;
  markAllPending: boolean;
  markAllFailed: boolean;
}

export function useNotificationFeed(api: ApiClient, { enabled, open }: { enabled: boolean; open: boolean }) {
  const online = useNetworkState().isConnected !== false;
  const foreground = useAppActive();
  const live = enabled && online;

  const [count, setCount] = useState<number | null>(null);
  const [list, setList] = useState<ListState>({ state: "idle" });
  const [counting, setCounting] = useState(false);
  /** Grows with each count that arrives. */
  const [countSeen, setCountSeen] = useState(0);
  const [caughtUpFor, setCaughtUpFor] = useState(0);
  const [loadingMore, setLoadingMore] = useState(false);
  const [markReadFailed, setMarkReadFailed] = useState(false);
  const [markAllPending, setMarkAllPending] = useState(false);
  const [markAllFailed, setMarkAllFailed] = useState(false);
  const lastMarkRead = useRef<string | null>(null);

  // Every read answers only the scope it was asked in: going offline, signing out or
  // a newer read of the same thing makes an older answer stale.
  const scope = useRef(0);
  const countRead = useRef(0);
  const listRead = useRef(0);
  const pages = useRef<NotificationList[]>([]);

  useEffect(() => {
    if (live) return;
    scope.current += 1;
    pages.current = [];
    setCount(null);
    setCounting(false);
    setList({ state: "idle" });
    setLoadingMore(false);
    setMarkReadFailed(false);
    setMarkAllFailed(false);
    setMarkAllPending(false);
  }, [live]);

  const readCount = useCallback(() => {
    const mine = { scope: scope.current, read: ++countRead.current };
    const settle = (unread: number | null) => {
      if (mine.scope !== scope.current || mine.read !== countRead.current) return;
      setCounting(false);
      setCount(unread);
      setCountSeen((seen) => seen + 1);
    };
    setCounting(true);
    withRetry(() => api.GET("/api/v1/notifications/unread-count")).then(
      (data) => settle(data.unread_count),
      () => settle(null),
    );
  }, [api]);

  const readPage = useCallback(
    (offset: number) =>
      withRetry(() =>
        api.GET("/api/v1/notifications", { params: { query: { limit: NOTIFICATION_PAGE_SIZE, offset } } }),
      ),
    [api],
  );

  /** Reads the loaded pages again from the start (at least one), keeping what is shown meanwhile. */
  const readList = useCallback(() => {
    const mine = { scope: scope.current, read: ++listRead.current };
    const wanted = Math.max(1, pages.current.length);
    if (!pages.current.length) setList({ state: "loading" });
    void (async () => {
      const fresh: NotificationList[] = [];
      let offset: number | undefined = 0;
      while (offset !== undefined && fresh.length < wanted) {
        const page: NotificationList = await readPage(offset);
        fresh.push(page);
        offset = nextNotificationOffset(page);
      }
      return fresh;
    })().then(
      (fresh) => {
        if (mine.scope !== scope.current || mine.read !== listRead.current) return;
        pages.current = fresh;
        setList({ state: "ready", pages: fresh });
      },
      () => {
        if (mine.scope !== scope.current || mine.read !== listRead.current) return;
        pages.current = [];
        setList({ state: "error" });
      },
    );
  }, [readPage]);

  // The badge: on screen, online and signed in only, read now and every 45 seconds.
  useEffect(() => {
    if (!live || !foreground) return;
    readCount();
    const timer = setInterval(readCount, UNREAD_POLL_MS);
    return () => clearInterval(timer);
  }, [live, foreground, readCount]);

  // The list: only while the panel is open.
  useEffect(() => {
    if (live && open) readList();
  }, [live, open, readList]);

  // The badge counts notices the loaded list doesn't have: read the list again, once for each count.
  const unread = live ? (count ?? 0) : 0;
  const items = live && list.state === "ready" ? unreadNotices(list.pages) : undefined;
  const behind = Boolean(items && !items.length && unread > 0) && !counting;
  useEffect(() => {
    if (!open || !behind || caughtUpFor === countSeen) return;
    setCaughtUpFor(countSeen);
    pages.current = [];
    readList();
  }, [open, behind, caughtUpFor, countSeen, readList]);

  const refreshAll = useCallback(() => {
    readCount();
    readList();
  }, [readCount, readList]);

  const loadMore = useCallback(() => {
    const last = pages.current.at(-1);
    const offset = last ? nextNotificationOffset(last) : undefined;
    if (offset === undefined || !live) return;
    const mine = { scope: scope.current, read: listRead.current };
    setLoadingMore(true);
    readPage(offset).then(
      (page) => {
        if (mine.scope !== scope.current || mine.read !== listRead.current) return;
        pages.current = [...pages.current, page];
        setList({ state: "ready", pages: pages.current });
        setLoadingMore(false);
      },
      () => {
        if (mine.scope !== scope.current || mine.read !== listRead.current) return;
        pages.current = [];
        setList({ state: "error" });
        setLoadingMore(false);
      },
    );
  }, [live, readPage]);

  const markRead = useCallback(
    (id: string) => {
      if (!live) return;
      const mine = scope.current;
      lastMarkRead.current = id;
      setMarkReadFailed(false);
      once(() => api.POST("/api/v1/notifications/{notification_id}/read", { params: { path: { notification_id: id } } })).then(
        () => {
          if (mine === scope.current) refreshAll();
        },
        () => {
          if (mine === scope.current && lastMarkRead.current === id) setMarkReadFailed(true);
        },
      );
    },
    [api, live, refreshAll],
  );

  const markAllRead = useCallback(() => {
    if (!live) return;
    const mine = scope.current;
    setMarkAllFailed(false);
    setMarkAllPending(true);
    once(() => api.POST("/api/v1/notifications/read-all")).then(
      () => {
        if (mine !== scope.current) return;
        setMarkAllPending(false);
        refreshAll();
      },
      () => {
        if (mine !== scope.current) return;
        setMarkAllPending(false);
        setMarkAllFailed(true);
      },
    );
  }, [api, live, refreshAll]);

  const loaded = live && list.state === "ready" ? list.pages : undefined;
  const lastPage = loaded?.at(-1);
  return {
    online,
    unread,
    list: !live ? { state: "idle" } : behind && caughtUpFor === countSeen ? { state: "error" } : list,
    items,
    reloadList: readList,
    hasMore: lastPage ? nextNotificationOffset(lastPage) !== undefined : false,
    loadingMore,
    loadMore,
    markRead,
    markReadFailed: live && markReadFailed,
    retryMarkRead: () => {
      if (lastMarkRead.current) markRead(lastMarkRead.current);
    },
    markAllRead,
    markAllPending,
    markAllFailed: live && markAllFailed,
  } satisfies NotificationFeed;
}
