/**
 * The staff portal's Back trail (REQ-358 B): pure rules, no browser access. Plain data, safe
 * for server and client. The recorder (`components/staff/back-trail-recorder.tsx`) feeds
 * these rules from the browser; `BackLink` reads the result. The trail is only ever a hint:
 * every Back link also has a fixed fallback the signed-in person may open.
 */
import { itemIsCurrent, workspacesFor, type Department, type Workspace } from "./workspaces";

/** One browser history entry the person has been on. */
export interface TrailEntry {
  id: string;
  /** Path and query, as the address bar showed it. */
  address: string;
  title: string;
  /** Window scroll, saved as the person scrolls. */
  scroll: number;
  /** The entry the person came from when that was a different page. */
  origin?: string;
}

export interface Trail {
  entries: TrailEntry[];
  /** The entry the person is on now. */
  current?: string;
  /** Set by a Back link click: the entry the next arrival goes back to. */
  back?: string;
}

/** Most entries kept; the oldest go first. */
export const TRAIL_LIMIT = 50;
/** Every stored trail starts with this; the rest is the staff member and the sign-in. */
export const TRAIL_PREFIX = "staff-trail:";

/** How the person reached a history entry that carries no id yet. */
export type Arrival =
  /** A link, a router push or replace inside the portal. */
  | { how: "navigate" }
  /** Browser Back or Forward to an entry whose id the router dropped. */
  | { how: "traverse" }
  /** A fresh document load (pasted address, new tab, a plain GET form). */
  | { how: "load"; referrer?: string };

export const emptyTrail = (): Trail => ({ entries: [] });

/** The page an address shows: its path. Tabs, filters and page numbers are the query. */
export function pageOf(address: string): string {
  return address.split(/[?#]/)[0] ?? "";
}

export function samePage(a: string, b: string): boolean {
  return pageOf(a) === pageOf(b);
}

export function entryById(trail: Trail, id: string | undefined): TrailEntry | undefined {
  return id === undefined ? undefined : trail.entries.find((entry) => entry.id === id);
}

/** The page Back leads to from the current entry, if the trail knows one. */
export function originOf(trail: Trail): TrailEntry | undefined {
  return entryById(trail, entryById(trail, trail.current)?.origin);
}

function append(trail: Trail, entry: TrailEntry): Trail {
  const entries = [...trail.entries, entry].slice(-TRAIL_LIMIT);
  return { entries, current: entry.id };
}

/** Arriving at an entry that already has an id: browser Back or Forward, or a reload. */
export function arriveKnown(trail: Trail, id: string, address: string, title: string): Trail {
  if (entryById(trail, id)) return { entries: trail.entries, current: id };
  // An id this trail never stored (another sign-in's tab): a start with nowhere to go back to.
  return append(trail, { id, address, title, scroll: 0 });
}

/**
 * Arriving at an entry with no id. Returns the new trail and the id to write into the entry.
 * - after a Back link click, the entry is the one Back chose (its own origin stays, so
 *   repeated Back walks home instead of bouncing);
 * - the same page as the entry the person was on (a tab, filter, search or page number, or an
 *   entry the router replaced) keeps that entry's origin;
 * - a different page reached from the current entry takes it as origin;
 * - browser Back or Forward to an entry whose id was lost takes the latest entry with that
 *   address, when there is one;
 * - a fresh load counts as reached from the current entry only when the referrer is its
 *   address; otherwise (pasted address, new tab) it has no origin.
 */
export function arriveNew(
  trail: Trail,
  arrival: Arrival,
  next: { id: string; address: string; title: string },
): { trail: Trail; id: string } {
  const back = entryById(trail, trail.back);
  if (back && samePage(back.address, next.address)) {
    return { trail: { entries: trail.entries, current: back.id }, id: back.id };
  }
  const base: Trail = { entries: trail.entries, current: trail.current };
  if (arrival.how === "traverse") {
    const known = base.entries.findLast((entry) => entry.address === next.address);
    if (known) return { trail: { entries: base.entries, current: known.id }, id: known.id };
  }
  const previous = entryById(base, base.current);
  let origin: string | undefined;
  if (previous && arrival.how !== "traverse") {
    if (samePage(previous.address, next.address)) origin = previous.origin;
    else if (arrival.how === "navigate") origin = previous.id;
    else if (arrival.referrer !== undefined && arrival.referrer === previous.address)
      origin = previous.id;
  }
  return {
    trail: append(base, { ...next, scroll: 0, ...(origin ? { origin } : {}) }),
    id: next.id,
  };
}

/** Saves the current entry's scroll or title (only the fields given). */
export function updateCurrent(
  trail: Trail,
  change: Partial<Pick<TrailEntry, "scroll" | "title">>,
): Trail {
  return {
    ...trail,
    entries: trail.entries.map((entry) =>
      entry.id === trail.current ? { ...entry, ...change } : entry,
    ),
  };
}

/** A Back link click: the next arrival on that entry's page is that entry. */
export function startBack(trail: Trail, id: string): Trail {
  return entryById(trail, id) ? { ...trail, back: id } : trail;
}

/** Reads a stored trail; anything malformed is an empty trail, never an error. */
export function parseTrail(raw: string | null): Trail {
  if (!raw) return emptyTrail();
  try {
    const value = JSON.parse(raw) as Partial<Trail>;
    const entries = Array.isArray(value.entries)
      ? value.entries.filter(
          (entry): entry is TrailEntry =>
            typeof entry?.id === "string" &&
            typeof entry.address === "string" &&
            entry.address.startsWith("/admin") &&
            typeof entry.title === "string" &&
            typeof entry.scroll === "number" &&
            (entry.origin === undefined || typeof entry.origin === "string"),
        )
      : [];
    return {
      entries: entries.slice(-TRAIL_LIMIT),
      current: typeof value.current === "string" ? value.current : undefined,
      back: typeof value.back === "string" ? value.back : undefined,
    };
  } catch {
    return emptyTrail();
  }
}

/** The page title without the product name the root layout adds. */
export function pageTitle(documentTitle: string): string {
  return documentTitle.replace(/\s*·\s*Cardvert$/, "").trim();
}

/** A Back link's fixed target: a page the signed-in person may open. */
export interface BackTarget {
  label: string;
  href: string;
}

const LISTS = {
  campaign: { label: "Campaigns", href: "/admin/campaigns" },
  driver: { label: "Drivers", href: "/admin/drivers" },
  company: { label: "Companies", href: "/admin/companies" },
  staff: { label: "Staff", href: "/admin/administration" },
  drivers_review: { label: "Reviews", href: "/admin/compliance?kind=drivers" },
  cars_review: { label: "Reviews", href: "/admin/compliance?kind=cars" },
  artwork_review: { label: "Reviews", href: "/admin/compliance?kind=artwork" },
  installations_review: { label: "Reviews", href: "/admin/compliance?kind=installations" },
  trips_review: { label: "Reviews", href: "/admin/compliance?kind=trips" },
} as const satisfies Record<string, BackTarget>;

export type BackRecord = keyof typeof LISTS;

function holds(workspaces: readonly Workspace[], href: string): boolean {
  const path = pageOf(href);
  return workspaces.some((workspace) => workspace.items.some((item) => itemIsCurrent(item, path)));
}

/**
 * Where Back leads with no trail: the record's own list when the person's department holds
 * that list, otherwise their department's home. Never a page that says "This belongs to".
 */
export function backFallback(
  record: BackRecord,
  departments: readonly Department[],
): BackTarget | undefined {
  const workspaces = workspacesFor(departments);
  const list = LISTS[record];
  if (holds(workspaces, list.href)) return list;
  const home = workspaces[0];
  if (!home) return undefined;
  const item = home.items.find((entry) => entry.href === home.home);
  return { label: item?.label ?? home.label, href: home.home };
}
