import "server-only";
import { cache } from "react";
import { adminValueFailure } from "@/lib/api/admin-read";
import { createApiClient, type ApiClient } from "@/lib/api/client";
import { getSessionToken } from "@/lib/auth/session";
import { companyLine, shortDay } from "@/lib/staff/format";

/** Compliance's five review queues, each the list behind one server count. */
export const REVIEW_KINDS = [
  { id: "drivers", label: "Drivers", source: "people" },
  { id: "cars", label: "Cars", source: "cars" },
  { id: "artwork", label: "Artwork", source: "artwork" },
  { id: "installations", label: "Installations", source: "photos" },
  { id: "trips", label: "Trips", source: "trips" },
] as const;

export type ReviewKind = (typeof REVIEW_KINDS)[number]["id"];

export function isReviewKind(value: unknown): value is ReviewKind {
  return REVIEW_KINDS.some((kind) => kind.id === value);
}

export interface ReviewRow {
  /** The record the review screen opens: driver, car, artwork, photos or flag id. */
  id: string;
  kind: ReviewKind;
  name: string;
  /** What is under review, in a few words. */
  what: string;
  href: string;
  /** When it started waiting (the server's own ordering key where it gives one). */
  at?: string;
  /** Sort key for the merged list. */
  order: string;
  /** The seven-day trip review target. */
  due?: string;
}

export interface ReviewPage {
  items: ReviewRow[];
  total: number;
}

type Reader = (
  api: ApiClient,
  limit: number,
  offset: number,
  /** Trips only: just the flags past the seven-day review (the Overview's late count). */
  late?: boolean,
) => Promise<ReviewPage | undefined>;

function page<T>(
  data: { items: T[]; total?: number | null } | undefined,
  limit: number,
  project: (row: T) => ReviewRow,
): ReviewPage | undefined {
  const total = data?.total;
  if (
    !data ||
    typeof total !== "number" ||
    !Number.isSafeInteger(total) ||
    total < 0 ||
    data.items.length > limit
  )
    return undefined;
  return { items: data.items.map(project), total };
}

const readers: Record<ReviewKind, Reader> = {
  drivers: async (api, limit, offset) => {
    const { data } = await api.GET("/api/v1/admin/drivers", {
      params: { query: { review: "person", limit, offset } },
    });
    return page(data, limit, (row) => ({
      id: row.id,
      kind: "drivers",
      name: row.full_name,
      what: row.stage === "applied" ? "Application" : "Renewal",
      href: `/admin/compliance/drivers/${row.id}`,
      at: row.waiting_since ?? undefined,
      order: row.waiting_since ?? row.updated_at,
    }));
  },
  cars: async (api, limit, offset) => {
    const { data } = await api.GET("/api/v1/admin/vehicles", {
      params: { query: { status: "pending", oldest_first: true, limit, offset } },
    });
    return page(data, limit, (row) => ({
      id: row.id,
      kind: "cars",
      name: row.driver_profile.full_name,
      what: [row.plate_number, [row.make, row.model].filter(Boolean).join(" ")]
        .filter(Boolean)
        .join(" · "),
      href: `/admin/compliance/cars/${row.id}`,
      at: row.waiting_since ?? undefined,
      order: row.waiting_since ?? row.created_at,
    }));
  },
  artwork: async (api, limit, offset) => {
    const { data } = await api.GET("/api/v1/admin/creatives/pending-review", {
      params: { query: { limit, offset } },
    });
    return page(data, limit, (row) => ({
      id: row.creative.id,
      kind: "artwork",
      // The artwork leads, as every other kind names its subject; its campaign beneath.
      name: row.creative.name?.trim() || "Artwork",
      // The company only when the campaign's name does not already start with it.
      what: [row.campaign_name, companyLine(row.campaign_name, row.organization.name)]
        .filter(Boolean)
        .join(" · "),
      href: `/admin/compliance/artwork/${row.creative.id}?campaign=${row.creative.campaign_id}`,
      at: row.creative.created_at,
      order: row.creative.created_at,
    }));
  },
  installations: async (api, limit, offset) => {
    const { data } = await api.GET("/api/v1/admin/installation-evidence/pending", {
      params: { query: { limit, offset } },
    });
    return page(data, limit, (row) => ({
      id: row.id,
      kind: "installations",
      name: row.driver_name ?? "Driver",
      what: row.campaign_name ?? "Campaign",
      href: `/admin/compliance/installations/${row.id}?job=${row.assignment_id}`,
      at: row.submitted_at,
      order: row.submitted_at,
    }));
  },
  trips: async (api, limit, offset, late) => {
    const { data } = await api.GET("/api/v1/admin/fraud-flags", {
      params: {
        query: {
          limit,
          offset,
          unresolved_only: true,
          group_by_trip: true,
          oldest_first: true,
          ...(late ? { late: true } : {}),
        },
      },
    });
    return page(data, limit, (row) => ({
      id: row.id,
      kind: "trips",
      name: row.driver_name ?? "Driver",
      // No-break spaces keep "Trip Tue 1 Dec" on one line when the row wraps.
      what: [
        row.campaign_name,
        row.trip_started_at ? `Trip ${shortDay(row.trip_started_at)}`.replace(/ /g, "\u00a0") : "",
      ]
        .filter(Boolean)
        .join(" · "),
      href: `/admin/compliance/trips/${row.id}`,
      at: row.detected_at,
      order: row.detected_at,
      due: row.review_due_at ?? undefined,
    }));
  },
};

/** One queue's page, oldest first; undefined when it cannot be read (never an empty list). */
export const readReviews = cache(
  async (
    kind: ReviewKind,
    limit: number,
    offset = 0,
    late = false,
  ): Promise<ReviewPage | undefined> => {
    try {
      return await readers[kind](createApiClient(await getSessionToken()), limit, offset, late);
    } catch (error) {
      return adminValueFailure(error);
    }
  },
);

/** The API's largest page. */
const POSITION_WINDOW = 100;

/**
 * Where a record sits in its queue, and the item to open after deciding it: the next
 * one, or the first other one when this was the last.
 */
export async function queuePlace(kind: ReviewKind, id: string) {
  const items: ReviewRow[] = [];
  let index = -1;
  let total: number;
  // Read on until the record and the one after it are known, or the queue ends.
  do {
    const read = await readReviews(kind, POSITION_WINDOW, items.length);
    if (!read) return { after: `/admin/compliance?kind=${kind}` };
    total = read.items.length ? read.total : items.length;
    items.push(...read.items);
    index = items.findIndex((row) => row.id === id);
  } while (items.length < total && (index < 0 || index === items.length - 1));
  const others = items.filter((row) => row.id !== id);
  const following = index >= 0 ? items[index + 1] : undefined;
  return {
    index: index >= 0 ? index + 1 : undefined,
    total,
    previous: index > 0 ? items[index - 1]?.href : undefined,
    next: following?.href,
    after: (following ?? others[0])?.href ?? (await nextOfAnyKind(kind)),
  };
}

/**
 * After the last item of one kind: the oldest item still waiting in another kind, in the
 * All tab's order, or the All tab itself when nothing else waits.
 */
async function nextOfAnyKind(done: ReviewKind): Promise<string> {
  const firsts = await Promise.all(
    REVIEW_KINDS.filter((kind) => kind.id !== done).map(async (kind) => {
      const read = await readReviews(kind.id, 1, 0);
      return read?.items[0];
    }),
  );
  const waiting = firsts
    .filter((row): row is ReviewRow => Boolean(row))
    .sort((a, b) => Date.parse(a.order) - Date.parse(b.order) || a.id.localeCompare(b.id));
  return waiting[0]?.href ?? "/admin/compliance";
}
