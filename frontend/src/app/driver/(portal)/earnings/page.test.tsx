import { render, screen } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ earnings: vi.fn(), journey: vi.fn(), tracker: vi.fn() }));
vi.mock("@/lib/api/client", () => ({ createApiClient: () => ({}) }));
vi.mock("@/lib/auth/session", () => ({ getSessionToken: async () => "token" }));
vi.mock("@/lib/auth/current-user", () => ({
  requireRole: async () => ({ user: { id: "driver", full_name: "Ada Driver" } }),
}));
vi.mock("@/lib/driver/load-daily-earnings", () => ({ loadDailyEarnings: mocks.earnings }));
vi.mock("@/lib/driver/load-campaign-journey", () => ({ loadDriverCampaignJourney: mocks.journey }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn() }),
  redirect: (url: string) => {
    throw new Error(`redirect:${url}`);
  },
}));

import Earnings from "./page";
const HOURS = {
  owed: [],
  payees: [null],
  own_pay_waits: null,
  payments: [],
  area_days: [],
  week_area_seconds: 0,
  full_week_seconds: 144_000,
};
beforeEach(() => vi.clearAllMocks());
it("shows days with one status and details reachable", async () => {
  mocks.earnings.mockResolvedValue({
    state: "ready",
    data: {
      ...HOURS,
      totals: [],
      days: [
        {
          day: "2026-10-09",
          amount: "10000.00",
          currency: "NGN",
          lines: [{ text: "Paid 10 Oct", tone: "paid" }],
          tripIds: ["trip"],
          toCome: 0,
        },
      ],
    },
  });
  render(await Earnings());
  expect(screen.getByText("₦10,000.00")).toBeVisible();
  expect(screen.getAllByText("Paid 10 Oct")).toHaveLength(1);
  expect(screen.getByRole("link", { name: "Trip 1", hidden: true })).toHaveAttribute(
    "href",
    "/driver/earnings/trips/trip",
  );
  expect(
    screen.queryByText(/Ready to be paid|How you get paid|Available/i),
  ).not.toBeInTheDocument();
});
it("says why a day earned nothing and links all of a day's trips", async () => {
  mocks.earnings.mockResolvedValue({
    state: "ready",
    data: {
      owed: [],
      payees: [null],
      own_pay_waits: null,
      payments: [],
      full_week_seconds: 144_000,
      week_area_seconds: 154_800,
      totals: [],
      days: [
        {
          day: "2026-10-09",
          amount: "10000.00",
          currency: "NGN",
          lines: [{ text: "Paid 10 Oct", tone: "paid" }],
          tripIds: ["paid"],
          toCome: 0,
        },
      ],
      area_days: [
        { day: "2026-10-11", seconds: 0, trip_ids: ["outside"] },
        { day: "2026-10-10", seconds: 10_800, trip_ids: ["extra"] },
        { day: "2026-10-09", seconds: 3_600, trip_ids: ["paid", "same-day"] },
      ],
    },
  });
  render(await Earnings());
  expect(screen.getByText("All 40 hours done this week. You drove 43 h.")).toBeVisible();
  expect(screen.getByText("No time counted")).toBeVisible();
  expect(screen.getByText("No extra pay after 40 hours")).toBeVisible();
  expect(
    screen.getAllByRole("link", { hidden: true }).map((link) => link.getAttribute("href")),
  ).toEqual(["outside", "extra", "paid", "same-day"].map((id) => `/driver/earnings/trips/${id}`));
});
it("links a held day to support", async () => {
  mocks.earnings.mockResolvedValue({
    state: "ready",
    data: {
      ...HOURS,
      totals: [],
      days: [
        {
          day: "2026-10-09",
          amount: "100",
          currency: "NGN",
          lines: [{ text: "On hold – contact support", tone: "held" }],
          tripIds: [],
          toCome: 0,
        },
      ],
    },
  });
  render(await Earnings());
  expect(screen.getByRole("link", { name: "Help" })).toHaveAttribute("href", "/driver/help");
});
it("shows this week, total and on-hold money from the server", async () => {
  mocks.earnings.mockResolvedValue({
    state: "ready",
    data: {
      ...HOURS,
      totals: [
        {
          currency: "NGN",
          today: "0.00",
          this_week: "2500.00",
          total: "12500.00",
          on_hold: "100.00",
        },
      ],
      days: [
        {
          day: "2026-10-09",
          amount: "100.00",
          currency: "NGN",
          lines: [{ text: "On hold – contact support", tone: "held" }],
          tripIds: [],
          toCome: 0,
        },
      ],
    },
  });
  render(await Earnings());
  expect(screen.getByText("This week").nextSibling).toHaveTextContent("₦2,500.00");
  expect(screen.getByText("Total").nextSibling).toHaveTextContent("₦12,500.00");
  expect(screen.getByText("On hold").nextSibling).toHaveTextContent("₦100.00");
});
it("shows successful empty history", async () => {
  mocks.earnings.mockResolvedValue({ state: "ready", data: { ...HOURS, totals: [], days: [] } });
  render(await Earnings());
  expect(screen.getByText("No earnings yet.")).toBeVisible();
  expect(
    screen.getByText("Paid every week, usually on Monday, for the week that ended on Sunday."),
  ).toBeVisible();
});
it("hides partial totals on failure", async () => {
  mocks.earnings.mockResolvedValue({ state: "unavailable" });
  render(await Earnings());
  expect(screen.getByRole("alert")).toHaveTextContent("complete daily history");
});
it("redirects expired sessions", async () => {
  mocks.earnings.mockResolvedValue({ state: "auth" });
  await expect(Earnings()).rejects.toThrow("redirect:/login");
});
