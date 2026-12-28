import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock("@/lib/api/client", () => ({ createApiClient: () => ({ GET: mocks.get }) }));
vi.mock("@/lib/auth/session", () => ({ getSessionToken: async () => "token" }));

import { queuePlace, readReviews } from "./queue";

beforeEach(() => {
  mocks.get.mockReset();
});

it("dates each car waiting for review from when it started waiting", async () => {
  mocks.get.mockResolvedValue({
    data: {
      items: [
        {
          id: "v1",
          plate_number: "KJA-123",
          make: "Toyota",
          model: "Corolla",
          created_at: "2026-10-01T09:00:00Z",
          waiting_since: "2026-11-28T09:00:00Z",
          driver_profile: { full_name: "Ada Obi" },
        },
      ],
      total: 1,
    },
  });
  const read = await readReviews("cars", 25, 0);
  expect(mocks.get).toHaveBeenCalledWith("/api/v1/admin/vehicles", {
    params: { query: { status: "pending", oldest_first: true, limit: 25, offset: 0 } },
  });
  expect(read?.items[0]).toMatchObject({
    name: "KJA-123",
    what: "Toyota Corolla",
    more: "Ada Obi",
    at: "2026-11-28T09:00:00Z",
    order: "2026-11-28T09:00:00Z",
  });
});

it("finds the next review beyond the API's largest page", async () => {
  const rows = Array.from({ length: 102 }, (_, index) => ({
    id: `v${index + 1}`,
    created_at: "2026-11-28T09:00:00Z",
    driver_profile: { full_name: `Driver ${index + 1}` },
  }));
  mocks.get.mockImplementation(async (_: string, options) => {
    const { limit, offset } = options.params.query;
    return { data: { items: rows.slice(offset, offset + limit), total: rows.length } };
  });
  const car = (id: number) => `/admin/compliance/cars/v${id}`;
  expect(await queuePlace("cars", "v100")).toEqual({
    index: 100,
    total: 102,
    previous: car(99),
    next: car(101),
    after: car(101),
  });
  expect(await queuePlace("cars", "v102")).toMatchObject({ next: undefined, after: car(1) });
});

it("goes to the oldest waiting item of any other kind after the last of one kind", async () => {
  mocks.get.mockImplementation(async (path: string) => {
    if (path === "/api/v1/admin/vehicles")
      return {
        data: {
          items: [{ id: "v1", created_at: "2026-11-28T09:00:00Z", driver_profile: {} }],
          total: 1,
        },
      };
    if (path === "/api/v1/admin/fraud-flags")
      return {
        data: { items: [{ id: "f1", detected_at: "2026-11-30T09:00:00Z" }], total: 1 },
      };
    if (path === "/api/v1/admin/installation-evidence/pending")
      return {
        data: {
          items: [{ id: "p1", assignment_id: "j1", submitted_at: "2026-11-29T09:00:00Z" }],
          total: 1,
        },
      };
    return { data: { items: [], total: 0 } };
  });
  expect(await queuePlace("cars", "v1")).toMatchObject({
    next: undefined,
    after: "/admin/compliance/installations/p1?job=j1",
  });
});

it("goes to the All tab when nothing else waits", async () => {
  mocks.get.mockImplementation(async (path: string) =>
    path === "/api/v1/admin/vehicles"
      ? {
          data: {
            items: [{ id: "v1", created_at: "2026-11-28T09:00:00Z", driver_profile: {} }],
            total: 1,
          },
        }
      : { data: { items: [], total: 0 } },
  );
  expect(await queuePlace("cars", "v1")).toMatchObject({ after: "/admin/compliance" });
});
