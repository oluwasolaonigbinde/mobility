import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const get = vi.hoisted(() => vi.fn());
const loadJourney = vi.hoisted(() => vi.fn());

vi.mock("@/lib/api/client", () => ({ createApiClient: () => ({ GET: get }) }));
vi.mock("@/lib/auth/session", () => ({ getSessionToken: vi.fn(async () => "token") }));
vi.mock("@/lib/auth/actions", () => ({ signOutAction: vi.fn() }));
vi.mock("@/lib/driver/load-campaign-journey", () => ({
  loadDriverCampaignJourney: loadJourney,
}));
vi.mock("./profile-form", () => ({ ProfileForm: () => <div>Profile form</div> }));
vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/navigation")>()),
  useRouter: () => ({ refresh: vi.fn() }),
}));

vi.mock("./document-renewals", () => ({ DocumentRenewals: () => <p>Your documents</p> }));
vi.mock("./phone-verification", () => ({ PhoneVerification: () => <p>Phone verification</p> }));

import DriverProfilePage from "./page";

describe("DriverProfilePage campaign authority", () => {
  beforeEach(() => {
    get.mockReset();
    loadJourney.mockResolvedValue({
      journey: {
        standing: "DEGRADED",
        summary: "Some authority could not be verified. Cardvert will not claim readiness.",
        canStart: false,
        hasCurrentTrip: false,
        steps: [
          {
            id: "vehicle",
            label: "Vehicle review",
            state: "degraded",
            title: "Car status unavailable",
            detail: "Cardvert cannot verify current vehicle evidence.",
            href: "/driver/profile",
          },
        ],
      },
      activationAssignment: null,
      currentTrip: null,
      trackerAssignment: null,
    });
    get.mockImplementation(async (path: string) => {
      if (path.endsWith("/profile")) {
        return {
          data: {
            full_name: "Ada Driver",
            email: "ada@example.com",
            onboarding_status: "active",
            work_blocks: [],
            painting: { campaigns: 0, needed: 12, painted: 0, due_milestone: null },
          },
        };
      }
      if (path.endsWith("/vehicles")) {
        return {
          data: {
            items: [
              {
                id: "11111111-1111-4111-8111-111111111111",
                plate_number: "ABC-123",
                vehicle_type: "car",
                status: "active",
                work_ready: true,
                work_block: null,
              },
            ],
          },
        };
      }
      if (path.endsWith("/campaign-assignments")) {
        return {
          data: {
            items: [
              {
                id: "22222222-2222-4222-8222-222222222222",
                status: "active",
              },
            ],
          },
        };
      }
      return { data: { items: [] } };
    });
  });

  it("shows server totals rather than the length of each limited page", async () => {
    const vehicle = {
      id: "11111111-1111-4111-8111-111111111111",
      plate_number: "ABC-123",
      vehicle_type: "car",
      status: "active",
    };
    get.mockImplementation(async (path: string, options?: { params?: { query?: object } }) => {
      const query = (options?.params?.query ?? {}) as Record<string, unknown>;
      if (path.endsWith("/profile")) {
        return {
          data: {
            full_name: "Ada Driver",
            email: "ada@example.com",
            onboarding_status: "active",
            work_blocks: [],
            painting: { campaigns: 13, needed: 12, painted: 0, due_milestone: 12 },
          },
        };
      }
      if (path.endsWith("/vehicles")) return { data: { items: [vehicle], total: 23 } };
      if (path.endsWith("/campaign-assignments")) return { data: { items: [], total: 64 } };
      if (path.endsWith("/earnings/ledger")) {
        expect(query).toEqual({ entry_type: "trip_payout", limit: 1 });
        return { data: { items: [], total: 205 } };
      }
      return { data: { items: [] } };
    });

    render(await DriverProfilePage());

    expect(screen.getByText("64")).toBeInTheDocument();
    expect(screen.getByText("205")).toBeInTheDocument();
    expect(screen.getByText("23")).toBeInTheDocument();
    expect(screen.getByText("Your cars · showing 1 of 23")).toBeInTheDocument();
    expect(
      screen.getByText("Completed campaigns: 13 of 12 for a free car painting"),
    ).toBeInTheDocument();
    expect(
      screen.getByText("Free car painting earned. We'll contact you to arrange it."),
    ).toBeInTheDocument();
  });

  it("keeps readiness on Home and shows plain account and car statuses", async () => {
    render(await DriverProfilePage());

    expect(screen.queryByText("Getting ready to drive")).not.toBeInTheDocument();
    expect(
      screen.getByText("Completed campaigns: 0 of 12 for a free car painting"),
    ).toBeInTheDocument();
    expect(screen.queryByText(/painting earned/)).not.toBeInTheDocument();
    expect(screen.queryByText("Car status unavailable")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Sign out" })).toBeInTheDocument();
    expect(screen.getByText("Active")).toBeInTheDocument();
    expect(screen.getByText("Approved")).toBeInTheDocument();
    expect(loadJourney).not.toHaveBeenCalled();
    expect(screen.getByText("Your documents")).toBeInTheDocument();
    expect(screen.getByText("Phone verification")).toBeInTheDocument();
    expect(screen.queryByText(/can't take jobs/)).not.toBeInTheDocument();
  });

  it("keeps a lapsed driver Active and says why they can't take jobs (D221)", async () => {
    const ready = get.getMockImplementation();
    get.mockImplementation(async (path: string, options?: unknown) => {
      if (path.endsWith("/profile"))
        return {
          data: {
            full_name: "Ada Driver",
            email: "ada@example.com",
            onboarding_status: "active",
            work_blocks: ["licence_expired", "car_approval_expired"],
            painting: { campaigns: 0, needed: 12, painted: 0, due_milestone: null },
          },
        };
      return ready?.(path, options);
    });

    render(await DriverProfilePage());

    expect(screen.getByText("Active")).toBeInTheDocument();
    expect(
      screen.getByText(
        "You can't take jobs right now: your licence has expired and your car's approval has expired. Renew in Profile.",
      ),
    ).toBeInTheDocument();
  });

  it("shows a car whose approval ended as Approval expired, not Approved (D221)", async () => {
    const ready = get.getMockImplementation();
    get.mockImplementation(async (path: string, options?: unknown) => {
      if (path.endsWith("/vehicles"))
        return {
          data: {
            items: [
              {
                id: "11111111-1111-4111-8111-111111111111",
                plate_number: "ABC-123",
                vehicle_type: "car",
                status: "active",
                work_ready: false,
                work_block: "car_approval_expired",
              },
            ],
          },
        };
      return ready?.(path, options);
    });

    render(await DriverProfilePage());

    expect(screen.getByText("Approval expired")).toBeInTheDocument();
    expect(screen.queryByText("Approved")).not.toBeInTheDocument();
  });

  it("asks nothing of a driver whose new documents are only being checked", async () => {
    const ready = get.getMockImplementation();
    get.mockImplementation(async (path: string, options?: unknown) => {
      if (path.endsWith("/profile"))
        return {
          data: {
            full_name: "Ada Driver",
            email: "ada@example.com",
            onboarding_status: "active",
            work_blocks: ["documents_in_review"],
            painting: { campaigns: 0, needed: 12, painted: 0, due_milestone: null },
          },
        };
      return ready?.(path, options);
    });

    render(await DriverProfilePage());

    expect(
      screen.getByText("You can't take jobs right now: your new documents are being checked."),
    ).toBeInTheDocument();
  });

  it("asks nothing of a driver whose ID and bank checks are still with Terrax Media", async () => {
    const ready = get.getMockImplementation();
    get.mockImplementation(async (path: string, options?: unknown) => {
      if (path.endsWith("/profile"))
        return {
          data: {
            full_name: "Ada Driver",
            email: "ada@example.com",
            onboarding_status: "active",
            work_blocks: ["documents_not_approved"],
            painting: { campaigns: 0, needed: 12, painted: 0, due_milestone: null },
          },
        };
      return ready?.(path, options);
    });

    render(await DriverProfilePage());

    expect(
      screen.getByText(
        "You can't take jobs right now: your ID and bank checks aren't complete yet.",
      ),
    ).toBeInTheDocument();
  });
});
