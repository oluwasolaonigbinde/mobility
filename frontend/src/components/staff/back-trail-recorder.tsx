"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import {
  createContext,
  Suspense,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { DRIVER_SESSION_CHANNEL } from "@/components/driver/logout-button";
import {
  arriveKnown,
  arriveNew,
  emptyTrail,
  markRefused,
  originOf,
  pageTitle,
  parseTrail,
  staffAddress,
  startBack,
  TRAIL_PREFIX,
  updateCurrent,
  type Arrival,
  type Trail,
  type TrailEntry,
} from "@/lib/staff/back-trail";

/** The id each history entry carries, beside the router's own fields (kept intact). */
const HISTORY_KEY = "__staffTrail";
/** How long a Back link waits for the page to be tall enough to restore its scroll. */
const RESTORE_MS = 2000;
const SAVE_MS = 250;

interface BackTrailValue {
  /** Opens the entry's page; false when its address is not a staff page (nothing happens). */
  goBack: (entry: TrailEntry) => boolean;
  /** The page on `page` (its path) said "This belongs to …". */
  refused: (page: string) => void;
}

const BackTrailContext = createContext<BackTrailValue | null>(null);

/** The page the origin was worked out for, so a page never shows its predecessor's. */
interface View {
  page: string;
  origin?: TrailEntry;
}

/**
 * The current page's origin, told to the Back links that watch it. Deliberately not in the
 * context above: a context value that changes on arrival, while the page below is still
 * arriving from the server, makes React discard the server's page and render it again.
 */
let view: View | undefined;
const watchers = new Set<() => void>();
function show(next: View | undefined) {
  view = next;
  for (const tell of watchers) tell();
}
const watch = (tell: () => void) => {
  watchers.add(tell);
  return () => {
    watchers.delete(tell);
  };
};
const useView = () =>
  useSyncExternalStore(
    watch,
    () => view,
    () => undefined,
  );

/** The current page's origin, if the trail knows one; undefined outside the staff shell. */
export function useBackOrigin(): {
  origin?: TrailEntry;
  goBack?: (entry: TrailEntry) => boolean;
} {
  const value = useContext(BackTrailContext);
  const shown = useView();
  const pathname = usePathname();
  if (!value || shown?.page !== pathname) return {};
  return { origin: shown.origin, goBack: value.goBack };
}

function read(key: string): Trail {
  try {
    return parseTrail(window.sessionStorage.getItem(key));
  } catch {
    return emptyTrail();
  }
}

/**
 * The one key this tab may write: the signed-in staff member's. Unset after sign-out, so
 * nothing (a scroll save, the page being left) writes a trail again until the next sign-in.
 */
let liveKey: string | undefined;

function write(key: string, trail: Trail) {
  if (key !== liveKey) return;
  try {
    window.sessionStorage.setItem(key, JSON.stringify(trail));
  } catch {
    // Storage full or blocked: Back falls back to its fixed page.
  }
}

/** Signed out: forgets every trail in this tab and stops recording. */
export function endTrails() {
  liveKey = undefined;
  clearTrails();
}

/** Marks the page it is shown on as a refusal, which Back never leads to. */
export function RefusalMark() {
  const value = useContext(BackTrailContext);
  const shown = useView();
  // Runs again on each arrival, so the mark lands on this page's entry whatever the order.
  useEffect(() => value?.refused(window.location.pathname), [value, shown]);
  return null;
}

/** Removes every stored trail but `keep`. */
export function clearTrails(keep?: string) {
  try {
    const store = window.sessionStorage;
    for (let index = store.length - 1; index >= 0; index -= 1) {
      const name = store.key(index);
      if (name?.startsWith(TRAIL_PREFIX) && name !== keep) store.removeItem(name);
    }
  } catch {
    // Nothing stored or storage blocked.
  }
}

const historyId = (): string | undefined => {
  const value = (window.history.state as Record<string, unknown> | null)?.[HISTORY_KEY];
  return typeof value === "string" ? value : undefined;
};

/**
 * Writes the id into the current history entry, keeping the router's state as it is. Only an
 * entry with no id yet (new, or one the router rewrote) takes it: an entry that carries
 * another id is another visit, and is never given this one.
 */
function stamp(id: string) {
  if (historyId() !== undefined) return;
  window.history.replaceState({ ...(window.history.state ?? {}), [HISTORY_KEY]: id }, "");
}

const newId = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
const here = () => window.location.pathname + window.location.search;

/** The referrer's path and query when it is this site; a page elsewhere is no referrer. */
function sameSiteReferrer(): string | undefined {
  try {
    const url = new URL(document.referrer);
    return url.origin === window.location.origin ? url.pathname + url.search : undefined;
  } catch {
    return undefined;
  }
}

/** Scrolls to `y` once the page is tall enough; gives up quietly after a short time. */
function restoreScroll(y: number) {
  if (y <= 0) return;
  const until = Date.now() + RESTORE_MS;
  let stopped = false;
  const stop = () => {
    stopped = true;
    for (const name of ["wheel", "touchstart", "keydown"]) window.removeEventListener(name, stop);
  };
  for (const name of ["wheel", "touchstart", "keydown"])
    window.addEventListener(name, stop, { passive: true });
  const step = () => {
    if (stopped) return;
    if (document.documentElement.scrollHeight - window.innerHeight >= y) {
      window.scrollTo(0, y);
      stop();
    } else if (Date.now() < until) window.requestAnimationFrame(step);
    else stop();
  };
  window.requestAnimationFrame(step);
}

/**
 * Keeps the browser tab's Back trail in session storage under `storageKey` (the staff member
 * and this sign-in), one entry per history entry, and gives `BackLink` the current origin.
 */
export function BackTrail({ storageKey, children }: { storageKey: string; children: ReactNode }) {
  const router = useRouter();
  const goBack = useCallback(
    (entry: TrailEntry) => {
      const address = staffAddress(entry.address);
      if (!address) return false;
      write(storageKey, startBack(read(storageKey), entry.id));
      router.push(address, { scroll: false });
      return true;
    },
    [router, storageKey],
  );
  const refused = useCallback(
    (page: string) => write(storageKey, markRefused(read(storageKey), page)),
    [storageKey],
  );
  const value = useMemo(() => ({ goBack, refused }), [goBack, refused]);

  // Signed out (here, or in another tab of this browser): forget every trail and stop.
  useEffect(() => {
    const end = () => {
      endTrails();
      show(undefined);
    };
    window.addEventListener("cardvert-driver-logout", end);
    const channel =
      "BroadcastChannel" in window ? new BroadcastChannel(DRIVER_SESSION_CHANNEL) : undefined;
    if (channel)
      channel.onmessage = (event: MessageEvent) => {
        if ((event.data as { type?: string } | null)?.type === "logout") end();
      };
    return () => {
      window.removeEventListener("cardvert-driver-logout", end);
      channel?.close();
      show(undefined);
    };
  }, []);
  return (
    <BackTrailContext.Provider value={value}>
      <Suspense fallback={null}>
        <Recorder storageKey={storageKey} onArrive={show} />
      </Suspense>
      {children}
    </BackTrailContext.Provider>
  );
}

function Recorder({
  storageKey,
  onArrive,
}: {
  storageKey: string;
  onArrive: (view: View) => void;
}) {
  const pathname = usePathname() ?? "";
  const search = useSearchParams()?.toString() ?? "";
  const address = search ? `${pathname}?${search}` : pathname;
  const loaded = useRef(false);
  const current = useRef<{ id: string; address: string }>(undefined);

  /**
   * The person is on the history entry the browser shows now: takes it from its own id, or
   * gives it one. `traverse` is browser Back or Forward (or a jump from its history menu).
   */
  const arrive = useCallback(
    (page: string, traverse: boolean) => {
      // The browser's own address, as typed or linked: the hooks' query is re-encoded.
      const at = here();
      const before = read(storageKey);
      const title = pageTitle(document.title);
      const known = historyId();
      let trail: Trail;
      let id: string;
      let restore: number | undefined;
      if (known) {
        id = known;
        trail = arriveKnown(before, known, at, title);
      } else {
        const arrival: Arrival = !loaded.current
          ? { how: "load", referrer: sameSiteReferrer() }
          : traverse
            ? { how: "traverse" }
            : { how: "navigate" };
        ({ trail, id, restore } = arriveNew(before, arrival, { id: newId(), address: at, title }));
        stamp(id);
      }
      loaded.current = true;
      current.current = { id, address: at };
      write(storageKey, trail);
      onArrive({ page, origin: originOf(trail) });
      if (restore) restoreScroll(restore);
      return { at, id };
    },
    [storageKey, onArrive],
  );

  // This sign-in's trail is the one recorded; another sign-in's in this tab is removed unread.
  useEffect(() => {
    liveKey = storageKey;
    clearTrails(storageKey);
  }, [storageKey]);

  useEffect(() => {
    // Every Back, Forward or history-menu jump is another entry, even at the same address
    // (where the router shows no change and the arrival below does not run): take it now.
    const onPop = () => {
      arrive(window.location.pathname, true);
    };
    // Saves where the person is on the page they are on, and keeps its id in its entry
    // (the router drops other state when it rewrites an entry). Never on an entry that
    // carries another id: that is another visit, not the one recorded as current.
    const save = () => {
      const now = current.current;
      const there = historyId();
      if (!now || here() !== now.address || (there !== undefined && there !== now.id)) return;
      stamp(now.id);
      write(
        storageKey,
        updateCurrent(read(storageKey), {
          scroll: Math.round(window.scrollY),
          title: pageTitle(document.title),
        }),
      );
    };
    let timer: number | undefined;
    const onScroll = () => {
      if (timer === undefined)
        timer = window.setTimeout(() => {
          timer = undefined;
          save();
        }, SAVE_MS);
    };
    const onClick = (event: MouseEvent) => {
      if ((event.target as Element | null)?.closest?.("a[href]")) save();
    };
    window.addEventListener("popstate", onPop);
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("pagehide", save);
    document.addEventListener("click", onClick, true);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("popstate", onPop);
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("pagehide", save);
      document.removeEventListener("click", onClick, true);
    };
  }, [storageKey, arrive]);

  // A new address. After Back or Forward the entry was already taken on `popstate` and
  // carries its id, so this only repeats it, now with the page the router shows.
  useEffect(() => {
    const { at, id } = arrive(pathname, false);
    // The new page's title may arrive after it renders; this is the name Back will show.
    const later = window.setTimeout(() => {
      if (here() === at && current.current?.id === id)
        write(storageKey, updateCurrent(read(storageKey), { title: pageTitle(document.title) }));
    }, 600);
    return () => window.clearTimeout(later);
  }, [address, pathname, storageKey, arrive]);

  return null;
}
