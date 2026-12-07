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
  useState,
  type ReactNode,
} from "react";
import {
  arriveKnown,
  arriveNew,
  emptyTrail,
  entryById,
  originOf,
  pageTitle,
  parseTrail,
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
  /** The page the origin was worked out for, so a page never shows its predecessor's. */
  page?: string;
  origin?: TrailEntry;
  goBack: (entry: TrailEntry) => void;
}

const BackTrailContext = createContext<BackTrailValue | null>(null);

/** The current page's origin, if the trail knows one; undefined outside the staff shell. */
export function useBackOrigin(): { origin?: TrailEntry; goBack?: (entry: TrailEntry) => void } {
  const value = useContext(BackTrailContext);
  const pathname = usePathname();
  if (!value || value.page !== pathname) return {};
  return { origin: value.origin, goBack: value.goBack };
}

function read(key: string): Trail {
  try {
    return parseTrail(window.sessionStorage.getItem(key));
  } catch {
    return emptyTrail();
  }
}

function write(key: string, trail: Trail) {
  try {
    window.sessionStorage.setItem(key, JSON.stringify(trail));
  } catch {
    // Storage full or blocked: Back falls back to its fixed page.
  }
}

/** Removes every stored trail but `keep` (sign-out passes none). */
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

/** Writes the id into the current history entry, keeping the router's state as it is. */
function stamp(id: string) {
  if (historyId() === id) return;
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
  const [view, setView] = useState<{ page: string; origin?: TrailEntry }>();
  const goBack = useCallback(
    (entry: TrailEntry) => {
      write(storageKey, startBack(read(storageKey), entry.id));
      router.push(entry.address, { scroll: false });
    },
    [router, storageKey],
  );
  const value = useMemo(() => ({ ...view, goBack }), [view, goBack]);
  return (
    <BackTrailContext.Provider value={value}>
      <Suspense fallback={null}>
        <Recorder storageKey={storageKey} onArrive={setView} />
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
  onArrive: (view: { page: string; origin?: TrailEntry }) => void;
}) {
  const pathname = usePathname() ?? "";
  const search = useSearchParams()?.toString() ?? "";
  const address = search ? `${pathname}?${search}` : pathname;
  const loaded = useRef(false);
  const popped = useRef(false);
  const current = useRef<{ id: string; address: string }>(undefined);

  // Another sign-in's trail in this tab is removed; it is never read.
  useEffect(() => clearTrails(storageKey), [storageKey]);

  useEffect(() => {
    const onPop = () => {
      popped.current = true;
    };
    // Saves where the person is on the page they are on, and keeps its id in its entry
    // (the router drops other state when it rewrites an entry).
    const save = () => {
      const now = current.current;
      if (!now || here() !== now.address) return;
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
  }, [storageKey]);

  useEffect(() => {
    const before = read(storageKey);
    const title = pageTitle(document.title);
    const known = historyId();
    let trail: Trail;
    let id: string;
    if (known) {
      id = known;
      trail = arriveKnown(before, known, address, title);
    } else {
      const arrival: Arrival = !loaded.current
        ? { how: "load", referrer: sameSiteReferrer() }
        : popped.current
          ? { how: "traverse" }
          : { how: "navigate" };
      ({ trail, id } = arriveNew(before, arrival, { id: newId(), address, title }));
      stamp(id);
    }
    loaded.current = true;
    popped.current = false;
    current.current = { id, address };
    write(storageKey, trail);
    onArrive({ page: pathname, origin: originOf(trail) });
    if (before.back === id) restoreScroll(entryById(trail, id)?.scroll ?? 0);
    // The new page's title may arrive after it renders; this is the name Back will show.
    const later = window.setTimeout(() => {
      if (here() === address)
        write(storageKey, updateCurrent(read(storageKey), { title: pageTitle(document.title) }));
    }, 600);
    return () => window.clearTimeout(later);
  }, [address, pathname, storageKey, onArrive]);

  return null;
}
