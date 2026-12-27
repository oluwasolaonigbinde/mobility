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
  /** The page said "This belongs to …": never a place Back leads to. */
  refused?: boolean;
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

const BASE = "https://staff.invalid";

/** The Inbox item an address opens in place of its list, which makes it a page of its own. */
function inboxItem(address: string): string | undefined {
  if (pageOf(address) !== "/admin/customer-service") return undefined;
  const query = new URL(address, BASE).searchParams;
  return query.get("open") ?? query.get("enquiry") ?? undefined;
}

export function samePage(a: string, b: string): boolean {
  return pageOf(a) === pageOf(b) && inboxItem(a) === inboxItem(b);
}

const REVIEW = /^\/admin\/compliance\/([^/]+)\/[^/]+$/;

/**
 * Two items of one queue: reviews of the same kind, or two Inbox items. The arrows, and the
 * item that follows a decision, lead from one to the other.
 */
function sameQueue(a: string, b: string): boolean {
  const kind = REVIEW.exec(pageOf(a))?.[1];
  if (kind) return kind === REVIEW.exec(pageOf(b))?.[1];
  return Boolean(inboxItem(a) && inboxItem(b));
}

export function entryById(trail: Trail, id: string | undefined): TrailEntry | undefined {
  return id === undefined ? undefined : trail.entries.find((entry) => entry.id === id);
}

/**
 * The address as a staff portal path and query, or undefined when it would lead anywhere
 * else: another site, or a path whose dot segments resolve outside `/admin`.
 */
export function staffAddress(address: string): string | undefined {
  if (!address.startsWith("/") || address.startsWith("//") || address.includes("\\"))
    return undefined;
  let url: URL;
  try {
    url = new URL(address, BASE);
  } catch {
    return undefined;
  }
  if (url.origin !== BASE) return undefined;
  if (url.pathname !== "/admin" && !url.pathname.startsWith("/admin/")) return undefined;
  return url.pathname + url.search;
}

/** The page Back leads to from the current entry, if the trail knows a permitted one. */
export function originOf(trail: Trail): TrailEntry | undefined {
  const origin = entryById(trail, entryById(trail, trail.current)?.origin);
  return origin && !origin.refused && staffAddress(origin.address) ? origin : undefined;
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
 * Arriving at an entry with no id. Returns the new trail, the id to write into the entry
 * (always the new one: no two history entries share an id) and, after a Back link click,
 * the scroll to restore.
 * - after a Back link click, the entry copies the one Back chose: its origin (so repeated
 *   Back walks home instead of bouncing) and its scroll;
 * - the same page as the entry the person was on (a tab, filter, search or page number, or an
 *   entry the router replaced) keeps that entry's origin;
 * - the next item of the same queue keeps it too, so Back leads to the list and not through
 *   every item before it;
 * - a different page reached from the current entry takes it as origin, unless that page
 *   was a refusal;
 * - browser Back or Forward to an entry whose id was lost is that entry when exactly one
 *   stored entry has its address; otherwise nothing tells them apart, so it has no origin
 *   (the fixed fallback) rather than a guessed one;
 * - a fresh load counts as reached from the current entry only when the referrer is its
 *   address; otherwise (pasted address, new tab) it has no origin.
 */
export function arriveNew(
  trail: Trail,
  arrival: Arrival,
  next: { id: string; address: string; title: string },
): { trail: Trail; id: string; restore?: number } {
  const base: Trail = { entries: trail.entries, current: trail.current };
  const back = entryById(trail, trail.back);
  if (back && samePage(back.address, next.address)) {
    const copy = { ...next, scroll: back.scroll, ...(back.origin ? { origin: back.origin } : {}) };
    return { trail: append(base, copy), id: next.id, restore: back.scroll };
  }
  if (arrival.how === "traverse") {
    const known = base.entries.filter((entry) => entry.address === next.address);
    if (known.length === 1)
      return { trail: { entries: base.entries, current: known[0]!.id }, id: known[0]!.id };
    return { trail: append(base, { ...next, scroll: 0 }), id: next.id };
  }
  const previous = entryById(base, base.current);
  let origin: string | undefined;
  if (previous) {
    if (samePage(previous.address, next.address)) origin = previous.origin;
    else if (previous.refused) origin = undefined;
    else if (
      arrival.how === "navigate" ||
      (arrival.referrer !== undefined && arrival.referrer === previous.address)
    )
      origin = sameQueue(previous.address, next.address) ? previous.origin : previous.id;
  }
  return {
    trail: append(base, { ...next, scroll: 0, ...(origin ? { origin } : {}) }),
    id: next.id,
  };
}

/** The current entry showed "This belongs to …" on `page` (its path): Back never leads there. */
export function markRefused(trail: Trail, page: string): Trail {
  return {
    ...trail,
    entries: trail.entries.map((entry) =>
      entry.id === trail.current && pageOf(entry.address) === page
        ? { ...entry, refused: true }
        : entry,
    ),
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
            staffAddress(entry.address) !== undefined &&
            typeof entry.title === "string" &&
            typeof entry.scroll === "number" &&
            (entry.origin === undefined || typeof entry.origin === "string") &&
            (entry.refused === undefined || typeof entry.refused === "boolean"),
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
