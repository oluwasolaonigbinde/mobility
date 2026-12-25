import { render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { components } from "@/lib/api/schema";
import { ApiError } from "@/lib/api/errors";

const { get, notFound, refresh } = vi.hoisted(() => ({
  get: vi.fn(),
  notFound: vi.fn(),
  refresh: vi.fn(),
}));

vi.mock("@/lib/api/client", () => ({
  createApiClient: () => ({ GET: get }),
}));
vi.mock("@/lib/auth/session", () => ({ getSessionToken: vi.fn() }));
vi.mock("next/navigation", () => ({ notFound, useRouter: () => ({ refresh }) }));

import DriverTripEarningsPage from "./page";

type Breakdown = components["schemas"]["DriverTripEarningsBreakdown"];

const paid = (amount: string) => ({
  status: "paid" as const,
  amount,
  paid_at: "2026-10-26T01:00:00Z",
});

function breakdown(overrides: Partial<Breakdown> = {}): Breakdown {
  return {
    trip_session_id: "00000000-0000-4000-8000-000000000001",
    formula_version: "payout_v5",
    amount: "750.00",
    currency: "NGN",
    eligible_seconds: 2700,
    excluded_seconds_by_reason: {},
    entries: [],
    parts: [{ status: "ready", amount: "750.00", paid_at: null }],
    superseded_by_recompute: false,
    ...overrides,
  };
}

describe("DriverTripEarningsPage", () => {
  beforeEach(() => {
    get.mockReset();
    notFound.mockReset();
  });

  it("explains each day's time and pay without internal codes", async () => {
    get.mockResolvedValue({
      data: breakdown({
        formula_version: "payout_v5",
        amount: "3500.00",
        excluded_seconds_by_reason: { stationary: 420 },
        days: [
          { lagos_day: "2026-07-20", seconds: 9000, distance_m: 48280, amount: "3000.00" },
          { lagos_day: "2026-07-21", seconds: 2460, distance_m: 8047, amount: "500.00" },
        ],
      }),
    });

    render(await DriverTripEarningsPage({ params: Promise.resolve({ tripId: "trip-v4" }) }));

    expect(screen.queryByText(/day rate|proportional|time only counts/i)).not.toBeInTheDocument();
    const panel = screen.getByRole("heading", { name: "Time counted" }).parentElement;
    if (!panel) throw new Error("expected time panel");
    expect(
      within(panel).getByText("2 h 30 min in the campaign area · 30.0 miles"),
    ).toBeInTheDocument();
    expect(within(panel).getByText("41 min in the campaign area · 5.0 miles")).toBeInTheDocument();
    expect(within(panel).getByText(/3,000\.00/)).toBeInTheDocument();
    expect(within(panel).getByText(/500\.00/)).toBeInTheDocument();
    expect(within(panel).getByText("Stops longer than 5 minutes")).toBeInTheDocument();
    expect(screen.queryByText(/payout_v5|d39|stationary/)).not.toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Verified time" })).not.toBeInTheDocument();
  });
  it("labels an overpayment correction as a deduction, not a release", async () => {
    const entry = {
      id: "00000000-0000-4000-8000-0000000000e1",
      currency: "NGN",
      description: "Correct overpayment",
      occurred_at: "2026-10-26T10:00:00Z",
    };
    get.mockResolvedValue({
      data: breakdown({
        entries: [
          { ...entry, entry_type: "reversal", status: "available", amount: "100.00" },
          {
            ...entry,
            id: "00000000-0000-4000-8000-0000000000e2",
            description: "Withdrawn correction",
            entry_type: "reversal",
            status: "voided",
            amount: "40.00",
          },
        ] as Breakdown["entries"],
      }),
    });

    render(await DriverTripEarningsPage({ params: Promise.resolve({ tripId: "trip-v4" }) }));

    const deduction = screen.getAllByText("Deduction")[0]?.closest("li");
    if (!deduction) throw new Error("expected the correction entry");
    expect(within(deduction).getAllByText("Deduction")).toHaveLength(2);
    expect(within(deduction).queryByText("Ready")).not.toBeInTheDocument();
    expect(screen.queryByText("Correct overpayment")).not.toBeInTheDocument();
    expect(screen.queryByText("Withdrawn correction")).not.toBeInTheDocument();
    const withdrawn = screen.getByText("Cancelled").closest("li");
    if (!withdrawn) throw new Error("expected the voided entry");
    expect(within(withdrawn).getAllByText("Deduction")).toHaveLength(1);
  });

  it.each(["Manual negative adjustment", "Day true-up reversal"])(
    "hides %s, keeps the time and dates the deduction by its work day",
    async (description) => {
      get.mockResolvedValue({
        data: breakdown({
          amount: "9900.00",
          to_deduct: "100.00",
          parts: [paid("10000.00")],
          days: [
            { lagos_day: "2026-10-24", seconds: 14400, distance_m: 119575, amount: "10000.00" },
          ],
          entries: [
            {
              id: "00000000-0000-4000-8000-0000000000e3",
              currency: "NGN",
              description,
              entry_type: "reversal",
              status: "available",
              amount: "100.00",
              occurred_at: "2026-10-27T09:00:00Z",
              work_days: [{ day: "2026-10-24", amount: "100.00" }],
            },
          ] as Breakdown["entries"],
        }),
      });

      render(await DriverTripEarningsPage({ params: Promise.resolve({ tripId: "trip-v4" }) }));

      expect(screen.getByText("₦9,900.00")).toBeInTheDocument();
      expect(screen.getByText("₦10,000.00 paid · ₦100.00 to be deducted")).toBeInTheDocument();
      expect(screen.getByText("4 h in the campaign area · 74.3 miles")).toBeInTheDocument();
      expect(screen.queryByText("No time counted on this trip.")).not.toBeInTheDocument();
      expect(screen.queryByText(description)).not.toBeInTheDocument();
      const deduction = screen.getAllByText("Deduction")[0]?.closest("li");
      if (!deduction) throw new Error("expected the deduction entry");
      expect(within(deduction).getAllByText("Deduction")).toHaveLength(2);
      expect(within(deduction).getByText(/24 Oct/)).toBeInTheDocument();
      expect(within(deduction).queryByText(/27 Oct/)).not.toBeInTheDocument();
    },
  );

  it("explains partial recovery using the existing amounts", async () => {
    get.mockResolvedValue({
      data: breakdown({ amount: "9700.00", parts: [paid("10000.00")], to_deduct: "208.92" }),
    });
    render(await DriverTripEarningsPage({ params: Promise.resolve({ tripId: "trip-v4" }) }));
    expect(screen.getByText(/₦91.08 already deducted/)).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Pay for this trip" })).not.toBeInTheDocument();
  });
  it("shows no deduction note once nothing is left to deduct", async () => {
    get.mockResolvedValue({ data: breakdown({ amount: "9900.00", to_deduct: "0.00" }) });
    render(await DriverTripEarningsPage({ params: Promise.resolve({ tripId: "trip-v4" }) }));
    expect(screen.queryByText(/to be deducted/)).not.toBeInTheDocument();
  });

  it("renders only public hold, notice and dispute fields", async () => {
    get.mockImplementation(async (path: string) => {
      if (path.includes("earnings-breakdown")) return { data: breakdown() };
      return {
        data: {
          items: [
            {
              id: "00000000-0000-4000-8000-00000000000a",
              trip_session_id: "00000000-0000-4000-8000-000000000001",
              public_status: "under_review",
              reason: {
                code: "route_pattern_review",
                title: "Route",
                body: "This check is about the route of this trip.",
                version: "v1",
              },
              detected_at: "2026-08-21T09:00:00Z",
              reviewed_at: null,
              notices: [
                {
                  id: "00000000-0000-4000-8000-00000000000c",
                  type_key: "fraud_dispute_replied",
                  fraud_flag_id: "00000000-0000-4000-8000-00000000000a",
                  fraud_dispute_id: "00000000-0000-4000-8000-00000000000d",
                  trip_session_id: "00000000-0000-4000-8000-000000000001",
                  template_version: "v1",
                  outcome: "raw_internal_outcome",
                  created_at: "2026-08-21T10:00:00Z",
                },
              ],
              dispute: {
                id: "00000000-0000-4000-8000-00000000000d",
                message: "My signal dropped near the bridge.",
                status: "replied",
                submitted_at: "2026-08-21T09:30:00Z",
                reply: "We checked the route and completed the review.",
                replied_at: "2026-08-21T10:00:00Z",
              },
              evidence: "secret_route_hash",
              internal_note: "do_not_expose",
              matched_trip_id: "private_matched_trip",
            },
          ],
        },
      };
    });

    const { container } = render(
      await DriverTripEarningsPage({
        params: Promise.resolve({ tripId: "00000000-0000-4000-8000-000000000001" }),
      }),
    );

    expect(screen.getByText("Route")).toBeInTheDocument();
    expect(screen.getByText("On hold – under review")).toBeInTheDocument();
    expect(screen.getByText("Terrax Media replied to you.")).toBeInTheDocument();
    expect(screen.getByText("My signal dropped near the bridge.")).toBeInTheDocument();
    expect(screen.getByText("We checked the route and completed the review.")).toBeInTheDocument();
    expect(container).not.toHaveTextContent(/secret_route_hash|do_not_expose|private_matched_trip/);
    expect(container).not.toHaveTextContent("raw_internal_outcome");
  });

  const pay = {
    id: "00000000-0000-4000-8000-0000000000e4",
    currency: "NGN",
    description: "Trip payout",
    entry_type: "trip_payout",
    status: "available",
    amount: "750.00",
    occurred_at: "2026-10-26T10:00:00Z",
  };
  const openPay = async (over: Partial<Breakdown>) => {
    get.mockImplementation(async (path: string) => ({
      data: path.includes("earnings-breakdown")
        ? breakdown({ entries: [pay] as Breakdown["entries"], ...over })
        : { items: [] },
    }));
    render(await DriverTripEarningsPage({ params: Promise.resolve({ tripId: "trip-v4" }) }));
    const entry = screen.getByText("Trip pay").closest("li");
    if (!entry) throw new Error("expected the pay entry");
    return within(entry);
  };

  it.each([
    ["ready", "Ready"],
    ["being_checked", "Being checked"],
    ["being_sent", "Being sent"],
    ["paid", "Paid"],
    ["went_to_debt", "Went to money you owed"],
    ["returned", "Returned by the bank – check your bank details or contact support"],
    ["on_hold", "On hold – contact support"],
  ] as const)("shows pay that is %s in the same words as its day", async (status, label) => {
    const entry = await openPay({ parts: [{ status, amount: "750.00", paid_at: null }] });
    expect(entry.getByText(label)).toBeInTheDocument();
    expect(
      screen.getByText("Paid every week, usually on Monday, for the week that ended on Sunday."),
    ).toBeInTheDocument();
  });

  it("promises nothing when nothing of the pay is outstanding", async () => {
    const entry = await openPay({ amount: "0.00", parts: [] });
    expect(entry.getByText("Nothing to pay")).toBeInTheDocument();
    expect(screen.queryByText("Ready")).not.toBeInTheDocument();
  });

  it("gives each state its amount when the pay is in several", async () => {
    const entry = await openPay({
      parts: [paid("350.00"), { status: "went_to_debt", amount: "400.00", paid_at: null }],
    });
    expect(screen.getByText("₦350.00 · Paid 26 Oct")).toBeInTheDocument();
    expect(screen.getByText("₦400.00 · Went to money you owed")).toBeInTheDocument();
    expect(entry.queryByText(/^Paid|^Went/)).not.toBeInTheDocument();
  });

  it("does not request holds after a missing earnings breakdown", async () => {
    get.mockRejectedValue(new ApiError(404, { code: "NOT_FOUND", message: "Trip not found" }));
    notFound.mockImplementation(() => {
      throw new Error("NEXT_NOT_FOUND");
    });

    await expect(
      DriverTripEarningsPage({
        params: Promise.resolve({ tripId: "00000000-0000-4000-8000-000000000001" }),
      }),
    ).rejects.toThrow("NEXT_NOT_FOUND");
    expect(get).toHaveBeenCalledTimes(1);
    expect(notFound).toHaveBeenCalledOnce();
  });

  it("withholds a verified amount when current hold authority is unavailable", async () => {
    get
      .mockResolvedValueOnce({ data: breakdown() })
      .mockRejectedValueOnce(
        new ApiError(503, { code: "PROVIDER_UNAVAILABLE", message: "provider unavailable" }),
      );

    render(
      await DriverTripEarningsPage({
        params: Promise.resolve({ tripId: "00000000-0000-4000-8000-000000000001" }),
      }),
    );

    expect(screen.getByRole("alert")).toHaveTextContent(/trip check status is unavailable/i);
    expect(screen.getByRole("alert")).toHaveTextContent(/couldn't load this trip's pay/i);
    expect(screen.queryByText("₦750.00")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Dispute message")).not.toBeInTheDocument();
  });
});
