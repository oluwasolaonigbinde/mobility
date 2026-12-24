import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ GET: vi.fn(), POST: vi.fn(), token: vi.fn() }));
vi.mock("@/lib/api/client", () => ({
  createApiClient: (token: string) => {
    mocks.token(token);
    return { GET: mocks.GET, POST: mocks.POST };
  },
}));
vi.mock("@/lib/auth/session", () => ({ getSessionToken: async () => "operator-token" }));

import { searchOperatorOptions } from "./queue-options";

const DRIVER = "22222222-2222-4222-8222-222222222222";
const UNAVAILABLE = { items: [], total: 0, error: "Selection list is unavailable. Try again." };

describe("searchOperatorOptions", () => {
  beforeEach(() => vi.resetAllMocks());
  it("can find a suspended driver's hub without allowing them to receive a job", async () => {
    mocks.GET.mockResolvedValue({
      data: {
        items: [
          {
            id: DRIVER,
            full_name: "Ada",
            email: "ada@example.test",
            usual_areas: ["kubwa"],
            onboarding_status: "suspended",
          },
        ],
        total: 1,
      },
    });
    expect(
      (await searchOperatorOptions({ kind: "driver_any", q: "Ada", offset: 0 })).items[0]
        ?.unavailable,
    ).toBeUndefined();
    expect(
      (await searchOperatorOptions({ kind: "driver", q: "Ada", offset: 0 })).items[0]?.unavailable,
    ).toBe("Driver: Suspended");
  });

  it("rejects malformed searches before reading any list", async () => {
    expect(await searchOperatorOptions({ kind: "driver", q: "x".repeat(121), offset: 0 })).toEqual({
      items: [],
      total: 0,
      error: "Select a valid search.",
    });
    expect(
      await searchOperatorOptions({ kind: "vehicle", q: "", offset: 0, parentId: "not-a-uuid" }),
    ).toEqual({ items: [], total: 0, error: "Select a valid search." });
    expect(await searchOperatorOptions({ kind: "campaign", q: "", offset: -25 })).toEqual({
      items: [],
      total: 0,
      error: "Select a valid search.",
    });
    expect(mocks.GET).not.toHaveBeenCalled();
  });

  it("lists only the campaigns the server says a correction can apply to, none greyed", async () => {
    mocks.GET.mockResolvedValue({
      data: {
        total: 60,
        items: [
          { id: "bbbbbbbb-0000-4000-8000-000000000002", name: "Paused", status: "paused" },
          { id: "cccccccc-0000-4000-8000-000000000003", name: "Live", status: "active" },
          { id: "dddddddd-0000-4000-8000-000000000004", name: "Stopped", status: "cancelled" },
        ],
      },
    });
    const result = await searchOperatorOptions({ kind: "campaign", q: "rain", offset: 25 });
    expect(mocks.token).toHaveBeenCalledWith("operator-token");
    expect(mocks.GET).toHaveBeenCalledExactlyOnceWith("/api/v1/admin/campaigns", {
      params: { query: { q: "rain", limit: 25, offset: 25, correctable: true } },
    });
    expect(result.total).toBe(60);
    expect(result.items.map((i) => [i.label, i.detail, i.unavailable])).toEqual([
      ["Paused", "Paused", undefined],
      ["Live", "Active", undefined],
      ["Stopped", "Cancelled", undefined],
    ]);
  });

  it("lists drivers with their usual areas and blocks drivers that are not active", async () => {
    mocks.GET.mockResolvedValue({
      data: {
        total: 2,
        items: [
          {
            id: DRIVER,
            full_name: "Ada Active",
            email: "ada@example.test",
            usual_areas: ["jabi", "wuse_ii"],
            onboarding_status: "active",
          },
          {
            id: "44444444-4444-4444-8444-444444444444",
            full_name: "Pending Pat",
            email: "pat@example.test",
            usual_areas: [],
            onboarding_status: "pending",
          },
          {
            id: "55555555-5555-4555-8555-555555555555",
            full_name: "Renewing Ray",
            email: "ray@example.test",
            usual_areas: ["kubwa"],
            onboarding_status: "active",
            stage: "needs_renewal",
          },
        ],
      },
    });
    const result = await searchOperatorOptions({ kind: "driver", q: "a", offset: 0 });
    expect(mocks.GET).toHaveBeenCalledWith("/api/v1/admin/drivers", {
      params: { query: { q: "a", limit: 25, offset: 0 } },
    });
    expect(result.items).toEqual([
      {
        id: DRIVER,
        label: "Ada Active",
        detail: "ada@example.test · Jabi, Wuse II",
        unavailable: undefined,
      },
      {
        id: "44444444-4444-4444-8444-444444444444",
        label: "Pending Pat",
        detail: "pat@example.test · No usual areas",
        unavailable: "Driver: Applicant",
      },
      {
        id: "55555555-5555-4555-8555-555555555555",
        label: "Renewing Ray",
        detail: "ray@example.test · Kubwa",
        unavailable: "Driver: Needs renewal",
      },
    ]);
  });

  it("requires a driver before listing vehicles and allows only cars that can work (D221)", async () => {
    expect(await searchOperatorOptions({ kind: "vehicle", q: "", offset: 0 })).toEqual({
      items: [],
      total: 0,
      error: "Select a driver first.",
    });
    expect(mocks.GET).not.toHaveBeenCalled();
    mocks.GET.mockResolvedValue({
      data: {
        total: 4,
        items: [
          {
            id: "v1",
            plate_number: "CAR-001",
            make: "Toyota",
            model: "Corolla",
            status: "active",
            vehicle_type: "car",
            work_ready: true,
          },
          {
            id: "v2",
            plate_number: "BIKE-002",
            make: null,
            model: "Okada",
            status: "active",
            vehicle_type: "motorcycle",
            work_ready: false,
          },
          {
            id: "v3",
            plate_number: "CAR-003",
            make: "Honda",
            model: null,
            status: "suspended",
            vehicle_type: "car",
            work_ready: false,
          },
          {
            // Active, but its approval passed its end date before the expiry sweep ran.
            id: "v4",
            plate_number: "CAR-004",
            make: "Kia",
            model: null,
            status: "active",
            vehicle_type: "car",
            work_ready: false,
          },
        ],
      },
    });
    const result = await searchOperatorOptions({
      kind: "vehicle",
      q: "CAR",
      offset: 0,
      parentId: DRIVER,
    });
    expect(mocks.GET).toHaveBeenCalledWith("/api/v1/admin/vehicles", {
      params: { query: { q: "CAR", limit: 25, offset: 0, driver_profile_id: DRIVER } },
    });
    expect(result.items.map((i) => [i.label, i.detail, i.unavailable])).toEqual([
      ["CAR-001", "Toyota · Corolla · Active", undefined],
      ["BIKE-002", "Okada · Active", "An active approved car is required"],
      ["CAR-003", "Honda · Suspended", "An active approved car is required"],
      ["CAR-004", "Kia · Active", "An active approved car is required"],
    ]);
  });

  it.each([
    ["campaign", undefined],
    ["driver", undefined],
    ["vehicle", DRIVER],
  ] as const)("reports %s lists without a response body as unavailable", async (kind, parentId) => {
    mocks.GET.mockResolvedValue({ data: undefined });
    expect(await searchOperatorOptions({ kind, q: "", offset: 0, parentId })).toEqual(UNAVAILABLE);
  });

  it("does not expose upstream failure details", async () => {
    mocks.GET.mockRejectedValue(new Error("internal host db-01 refused"));
    const result = await searchOperatorOptions({ kind: "driver", q: "", offset: 0 });
    expect(result).toEqual(UNAVAILABLE);
    expect(JSON.stringify(result)).not.toMatch(/db-01/);
  });
});
