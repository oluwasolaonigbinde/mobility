import { beforeEach, expect, it, vi } from "vitest";
import { ApiError } from "@/lib/api/errors";

const mocks = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock("@/lib/api/client", () => ({ createApiClient: () => ({ GET: mocks.get }) }));
vi.mock("@/lib/auth/session", () => ({ getSessionToken: async () => "token" }));

import { queuePlace, readReviews } from "./queue";

const respond = (items: unknown[], total: unknown = items.length) =>
  mocks.get.mockResolvedValue({ data: { items, total } });

beforeEach(() => {
  mocks.get.mockReset();
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
});

it.each([
  ["no body", undefined],
  ["no total", { items: [], total: null }],
  ["a fractional total", { items: [], total: 1.5 }],
  ["a negative total", { items: [], total: -1 }],
  ["more rows than asked for", { items: [{}, {}], total: 2 }],
])("treats a page with %s as unreadable, never as an empty queue", async (_name, data) => {
  mocks.get.mockResolvedValue({ data });
  expect(await readReviews("drivers", 1, 0)).toBeUndefined();
});

it("treats a failed read as unreadable", async () => {
  mocks.get.mockRejectedValue(new ApiError(503, { code: "unavailable", message: "down" }));
  expect(await readReviews("artwork", 25, 0)).toBeUndefined();
});

it("names a driver's review as an application or a renewal, dated from when it started waiting", async () => {
  respond([
    {
      id: "d1",
      full_name: "Ada Obi",
      stage: "applied",
      waiting_since: "2026-11-28T09:00:00Z",
      updated_at: "2026-11-01T09:00:00Z",
    },
    {
      id: "d2",
      full_name: "Bayo Ade",
      stage: "approved",
      waiting_since: null,
      updated_at: "2026-11-02T09:00:00Z",
    },
  ]);
  const read = await readReviews("drivers", 25, 0);
  expect(mocks.get).toHaveBeenCalledWith("/api/v1/admin/drivers", {
    params: { query: { review: "person", limit: 25, offset: 0 } },
  });
  expect(read?.items).toEqual([
    expect.objectContaining({
      name: "Ada Obi",
      what: "Application",
      href: "/admin/compliance/drivers/d1",
      at: "2026-11-28T09:00:00Z",
    }),
    expect.objectContaining({
      what: "Renewal",
      at: undefined,
      order: "2026-11-02T09:00:00Z",
    }),
  ]);
});

it("describes a car with only what is known of it", async () => {
  respond([
    {
      id: "v1",
      plate_number: "ABJ-1",
      make: "Kia",
      model: null,
      created_at: "2026-11-01T09:00:00Z",
      waiting_since: null,
      driver_profile: { full_name: "Ada Obi" },
    },
    {
      id: "v2",
      plate_number: "KJA-1",
      make: null,
      model: null,
      created_at: "2026-11-02T09:00:00Z",
      driver_profile: { full_name: "Bayo Ade" },
    },
  ]);
  const read = await readReviews("cars", 25, 0);
  expect(read?.items.map((row) => [row.name, row.what, row.more, row.at, row.order])).toEqual([
    ["ABJ-1", "Kia", "Ada Obi", undefined, "2026-11-01T09:00:00Z"],
    ["KJA-1", "", "Bayo Ade", undefined, "2026-11-02T09:00:00Z"],
  ]);
});

it("names artwork first with its campaign beneath, links it, and names photos and trips with fallbacks", async () => {
  respond([
    {
      campaign_name: "Wuse Blitz",
      organization: { name: "PalmPay" },
      creative: { id: "a1", name: "Door", campaign_id: "c1", created_at: "2026-11-03T09:00:00Z" },
    },
  ]);
  expect((await readReviews("artwork", 25, 0))?.items[0]).toMatchObject({
    name: "Door",
    what: "Wuse Blitz",
    more: "PalmPay",
    href: "/admin/compliance/artwork/a1?campaign=c1",
  });
  respond([
    {
      campaign_name: "PalmPay — Wuse Blitz",
      organization: { name: "PalmPay" },
      creative: { id: "a2", name: "Door", campaign_id: "c1", created_at: "2026-11-03T09:00:00Z" },
    },
  ]);
  expect((await readReviews("artwork", 25, 0))?.items[0]).toMatchObject({
    what: "PalmPay — Wuse Blitz",
    more: undefined,
  });
  respond([
    {
      campaign_name: "Wuse Blitz",
      organization: { name: "PalmPay" },
      creative: { id: "a3", name: "  ", campaign_id: "c1", created_at: "2026-11-03T09:00:00Z" },
    },
  ]);
  expect((await readReviews("artwork", 25, 0))?.items[0]?.name).toBe("Artwork");

  respond([
    { id: "p1", assignment_id: "j1", submitted_at: "2026-11-04T09:00:00Z" },
    {
      id: "p2",
      assignment_id: "j2",
      driver_name: "Ada Obi",
      campaign_name: "Wuse Blitz",
      submitted_at: "2026-11-05T09:00:00Z",
    },
  ]);
  expect(
    (await readReviews("installations", 25, 0))?.items.map((row) => [row.name, row.what]),
  ).toEqual([
    ["Driver", "Campaign"],
    ["Ada Obi", "Wuse Blitz"],
  ]);

  respond([
    { id: "f1", detected_at: "2026-11-06T09:00:00Z", review_due_at: null },
    {
      id: "f2",
      driver_name: "Ada Obi",
      campaign_name: "Wuse Blitz",
      trip_started_at: "2026-11-06T09:00:00Z",
      detected_at: "2026-11-07T09:00:00Z",
      review_due_at: "2026-11-09T09:00:00Z",
    },
  ]);
  const trips = await readReviews("trips", 25, 0);
  expect(trips?.items[0]).toMatchObject({ name: "Driver", what: "", due: undefined });
  expect(trips?.items[1]).toMatchObject({
    name: "Ada Obi",
    what: "Wuse Blitz",
    more: "Trip Fri 6 Nov",
    due: "2026-11-09T09:00:00Z",
  });
});

it("sends a decided record back to its own queue when the queue can't be read", async () => {
  mocks.get.mockRejectedValue(new ApiError(503, { code: "unavailable", message: "down" }));
  expect(await queuePlace("trips", "f1")).toEqual({ after: "/admin/compliance?kind=trips" });
});

it("gives no position for a record no longer in its queue, and goes to the first other one", async () => {
  respond([
    { id: "f1", detected_at: "2026-11-06T09:00:00Z" },
    { id: "f2", detected_at: "2026-11-07T09:00:00Z" },
  ]);
  expect(await queuePlace("trips", "gone")).toEqual({
    index: undefined,
    total: 2,
    previous: undefined,
    next: undefined,
    after: "/admin/compliance/trips/f1",
  });
});

it("stops reading when the queue shrinks under its total, and links the previous record", async () => {
  mocks.get.mockImplementation(async (_: string, options) =>
    options.params.query.offset === 0
      ? {
          data: {
            items: [
              { id: "f1", detected_at: "2026-11-06T09:00:00Z" },
              { id: "f2", detected_at: "2026-11-07T09:00:00Z" },
            ],
            total: 5,
          },
        }
      : { data: { items: [], total: 5 } },
  );
  expect(await queuePlace("trips", "f2")).toEqual({
    index: 2,
    total: 2,
    previous: "/admin/compliance/trips/f1",
    next: undefined,
    after: "/admin/compliance/trips/f1",
  });
});

it("breaks a tie between other kinds' oldest items by record", async () => {
  const at = "2026-11-28T09:00:00Z";
  mocks.get.mockImplementation(async (path: string) => {
    if (path === "/api/v1/admin/vehicles")
      return { data: { items: [{ id: "v1", created_at: at, driver_profile: {} }], total: 1 } };
    if (path === "/api/v1/admin/fraud-flags")
      return { data: { items: [{ id: "b", detected_at: at }], total: 1 } };
    if (path === "/api/v1/admin/installation-evidence/pending")
      return { data: { items: [{ id: "c", assignment_id: "j", submitted_at: at }], total: 1 } };
    if (path === "/api/v1/admin/drivers") throw new Error("offline");
    return { data: { items: [], total: 0 } };
  });
  expect(await queuePlace("cars", "v1")).toMatchObject({ after: "/admin/compliance/trips/b" });
});
