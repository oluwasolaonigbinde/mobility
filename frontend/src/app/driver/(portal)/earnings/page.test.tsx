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
const open = async (searchParams: { payments?: string; days?: string } = {}) =>
  render(await Earnings({ searchParams: Promise.resolve(searchParams) }));
const day = (n: number, changes: object = {}) => ({
  day: `2026-10-${String(n).padStart(2, "0")}`,
  amount: `${n}00.00`,
  currency: "NGN",
  lines: [{ text: "Paid", tone: "paid" }],
  tripIds: [],
  toCome: 0,
  ...changes,
});
const payment = (n: number) => ({
  id: `payment-${n}`,
  paid_to: null,
  status: "paid",
  amount: `${n}000.00`,
  currency: "NGN",
  paid_at: `2026-10-${String(n).padStart(2, "0")}T08:00:00Z`,
  returned_at: null,
  weeks: [],
});
beforeEach(() => vi.clearAllMocks());
it("opens a one-trip day's trip from anywhere on its row", async () => {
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
  await open();
  expect(screen.getByText("₦10,000.00")).toBeVisible();
  expect(screen.getAllByText("Paid 10 Oct")).toHaveLength(1);
  const row = screen.getByRole("link", { name: "9 Oct 2026" });
  expect(row).toHaveAttribute("href", "/driver/earnings/trips/trip");
  expect(row).toHaveAttribute("data-row-link");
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
  await open();
  expect(screen.getByText("All 40 hours done this week. You drove 43 h.")).toBeVisible();
  expect(screen.getByText("No time counted")).toBeVisible();
  expect(screen.getByText("No extra pay after 40 hours")).toBeVisible();
  expect(
    screen.getAllByRole("link", { hidden: true }).map((link) => link.getAttribute("href")),
  ).toEqual(["outside", "extra", "paid", "same-day"].map((id) => `/driver/earnings/trips/${id}`));
});
it("says where a held day is explained, and puts returned money right on its payment", async () => {
  const held = { text: "On hold – contact support", tone: "held", help: true };
  mocks.earnings.mockResolvedValue({
    state: "ready",
    data: {
      ...HOURS,
      totals: [],
      payments: [
        ...[9, 8, 7, 6].map(payment),
        { ...payment(5), status: "returned", paid_to: "Eko Cabs" },
        { ...payment(4), status: "returned" },
        { ...payment(3), status: "returned" },
      ],
      days: [
        day(9, { lines: [held], tripIds: ["checked"] }),
        day(8, { lines: [held], tripIds: ["first", "second"] }),
        day(5, { lines: [held] }),
        day(7, { lines: [{ text: "Returned by the bank", tone: "returned", help: true }] }),
        day(6, { lines: [{ text: "Your fleet is checking", tone: "returned" }] }),
      ],
    },
  });
  await open();
  expect(screen.getByRole("link", { name: "See why" })).toHaveAttribute(
    "href",
    "/driver/earnings/trips/checked",
  );
  // Pressing the words opens the day's own list, so they are part of its row.
  expect(screen.getByText("Open the trips to see why").closest("summary")).toHaveTextContent(
    "8 Oct 2026",
  );
  expect(screen.getByRole("link", { name: "Help" })).toHaveAttribute("href", "/driver/help");
  // One way to the bank details, on the newest payment that came back to the driver.
  const check = screen.getByRole("link", { name: "Check your bank details" });
  expect(check).toHaveAttribute("href", "/driver/profile#documents");
  expect(check.closest("li")).toHaveTextContent("₦4,000.00");
  // Every payment that came back stays listed while its money is unpaid, the fleet's too.
  for (const amount of ["₦5,000.00", "₦3,000.00"]) expect(screen.getByText(amount)).toBeVisible();
  expect(screen.queryByRole("link", { name: "Show all payments" })).not.toBeInTheDocument();
});
it("folds an old returned payment away once its money is paid", async () => {
  mocks.earnings.mockResolvedValue({
    state: "ready",
    data: {
      ...HOURS,
      totals: [],
      payments: [...[9, 8, 7, 6].map(payment), { ...payment(5), status: "returned" }],
      days: [day(5)],
    },
  });
  await open();
  expect(screen.queryByText("₦5,000.00")).toBeNull();
  expect(screen.getByRole("link", { name: "Show all payments" })).toBeVisible();
});
it("asks for missing bank details above the pay day, once", async () => {
  mocks.earnings.mockResolvedValue({
    state: "ready",
    data: {
      ...HOURS,
      own_pay_waits: "bank_details_needed",
      totals: [],
      payments: [{ ...payment(4), status: "returned" }],
      days: [day(4, { lines: [{ text: "Returned by the bank", tone: "returned", help: true }] })],
    },
  });
  await open();
  const asked = screen.getByText(/^We need your bank details before we can pay you\./);
  expect(
    asked.compareDocumentPosition(screen.getByText(/^Paid every week/)) &
      Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  expect(screen.getByRole("link", { name: "Add bank details" })).toHaveAttribute(
    "href",
    "/driver/profile#documents",
  );
  expect(screen.queryByRole("link", { name: "Check your bank details" })).toBeNull();
});
it("shows the newest payments and days, any older money that came back, and the rest when asked", async () => {
  mocks.earnings.mockResolvedValue({
    state: "ready",
    data: {
      ...HOURS,
      totals: [],
      payments: [6, 5, 4, 3, 2].map(payment),
      days: [
        ...[12, 11, 10, 9, 8, 7, 6, 5].map((n) => day(n)),
        day(4, { lines: [{ text: "Returned by the bank", tone: "returned", help: true }] }),
        day(3),
      ],
    },
  });
  const { unmount } = await open();
  const shown = (text: string) => screen.queryAllByText(text).length;
  expect([shown("₦3,000.00"), shown("₦2,000.00")]).toEqual([1, 0]);
  expect([shown("6 Oct 2026"), shown("5 Oct 2026"), shown("4 Oct 2026")]).toEqual([1, 0, 1]);
  const href = (name: string) => screen.getByRole("link", { name }).getAttribute("href");
  expect(href("Show all payments")).toBe("/driver/earnings?payments=all");
  expect(href("Show all days")).toBe("/driver/earnings?days=all");
  unmount();

  const payments = await open({ payments: "all" });
  expect([shown("₦2,000.00"), shown("3 Oct 2026")]).toEqual([1, 0]);
  expect(screen.queryByRole("link", { name: "Show all payments" })).not.toBeInTheDocument();
  // The other list stays as it was chosen.
  expect(href("Show all days")).toBe("/driver/earnings?payments=all&days=all");
  payments.unmount();

  await open({ payments: "all", days: "all" });
  expect([shown("5 Oct 2026"), shown("3 Oct 2026")]).toEqual([1, 1]);
  expect(screen.queryByRole("link", { name: /^Show all/ })).not.toBeInTheDocument();
});
it.each(["100.00", "0.00"])("shows this week, total and any money on hold: %s", async (on_hold) => {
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
          on_hold,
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
  await open();
  expect(screen.getByText("This week").nextSibling).toHaveTextContent("₦2,500.00");
  expect(screen.getByText("Total").nextSibling).toHaveTextContent("₦12,500.00");
  expect(screen.queryByText("On hold")?.nextSibling?.textContent).toBe(
    on_hold === "0.00" ? undefined : "₦100.00",
  );
});
it("shows successful empty history", async () => {
  mocks.earnings.mockResolvedValue({ state: "ready", data: { ...HOURS, totals: [], days: [] } });
  await open();
  expect(screen.getByText("No earnings yet.")).toBeVisible();
  expect(
    screen.getByText("Paid every week, usually on Monday, for the week that ended on Sunday."),
  ).toBeVisible();
});
it("hides partial totals on failure", async () => {
  mocks.earnings.mockResolvedValue({ state: "unavailable" });
  await open();
  expect(screen.getByRole("alert")).toHaveTextContent("Your earnings couldn't be loaded");
});
it("redirects expired sessions", async () => {
  mocks.earnings.mockResolvedValue({ state: "auth" });
  await expect(open()).rejects.toThrow("redirect:/login");
});
