import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";

vi.mock("next/navigation", async (original) => ({
  ...(await original<typeof import("next/navigation")>()),
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
}));
vi.mock("../actions", () => ({ giveFreeExtensionAction: vi.fn() }));

import { GuaranteePanel } from "./guarantee-panel";

const count = {
  cars: 10,
  days: 20,
  promised_car_days: 200,
  delivered_car_days: 175,
  counted_to: "2026-12-20",
  days_being_checked: 0,
  company_sees_less: false,
};

function show({
  over = {},
  status = "active",
  startsAt = "2026-12-01T00:00:00Z",
  ...props
}: {
  over?: Partial<Omit<typeof count, "counted_to"> & { counted_to: string | null }>;
  status?: string;
  given?: Parameters<typeof GuaranteePanel>[0]["given"];
  ownDateChange?: Parameters<typeof GuaranteePanel>[0]["ownDateChange"];
  startsAt?: string;
  canGive?: boolean;
  count?: undefined;
} = {}) {
  render(
    <GuaranteePanel
      campaign={{ id: "c1", status, start_at: startsAt, end_at: "2027-01-10T22:59:00Z" } as never}
      count={{ ...count, ...over }}
      canGive
      retryHref="/admin/campaigns/c1"
      {...props}
    />,
  );
  return screen.getByRole("region", { name: "Guarantee" });
}
const give = () => screen.queryByRole("button", { name: "Give free extra time" });

it("shows what was promised, delivered and is still short, and gives the time to make it up", () => {
  const panel = show();
  expect(panel).toHaveTextContent("Promised10 cars for 20 days (200 car-days)");
  expect(panel).toHaveTextContent("Short by25 car-days");
  expect(panel).toHaveTextContent(/Delivered175 car-days, counted to Sun,? 20 Dec/);
  expect(panel).toHaveTextContent("Extra time can't be given after the campaign ends.");
  fireEvent.click(give()!);
  const dialog = within(screen.getByRole("dialog", { name: "Give free extra time" }));
  expect(dialog.getByLabelText("New last day")).toHaveAttribute("min", "2027-01-11");
  expect(dialog.getByText("The company doesn't see this.")).toBeVisible();
});

it("counts to no day after the campaign's last one", () => {
  expect(show({ over: { counted_to: "2027-01-12" } })).toHaveTextContent(/counted to Sun,? 10 Jan/);
});

it("offers no extra time when nothing is short", () => {
  expect(show({ over: { delivered_car_days: 201 } })).not.toHaveTextContent(/Short by/);
  expect(give()).toBeNull();
});

it("offers it only to a login that may give it, and says who does", () => {
  expect(show({ canGive: false })).toHaveTextContent(
    /Operations can give free extra time until the campaign ends\./,
  );
  expect(give()).toBeNull();
});

const hint = () => {
  fireEvent.click(give()!);
  return screen.getByRole("dialog", { name: "Give free extra time" });
};

// 10 cars must still make up the shortfall; the last day is 10 January and today still counts.
it.each([
  [
    "2027-01-07T12:00:00Z",
    60,
    "at least 2 days beyond the current end, if 10 cars drive every day",
  ],
  ["2027-01-07T12:00:00Z", 50, "at least 1 day beyond the current end, if 10 cars drive every day"],
  [
    "2027-01-07T12:00:00Z",
    40,
    "4 days with 10 cars driving make that up, and 4 days are left, with today",
  ],
  [
    "2027-01-07T12:00:00Z",
    11,
    "2 days with 10 cars driving make that up, and 4 days are left, with today",
  ],
  // 00:30 on the last day in Nigeria.
  [
    "2027-01-09T23:30:00Z",
    10,
    "1 day with 10 cars driving makes that up, and 1 day is left, with today",
  ],
  ["2027-01-09T23:30:00Z", 11, "at least 1 day beyond the current end, if 10 cars drive every day"],
])("on %s, short by %i, says how many days to add", (now, short, text) => {
  vi.setSystemTime(now);
  show({ over: { delivered_car_days: 200 - short } });
  expect(hint()).toHaveTextContent(
    `Short by ${short} car-days: ${text}. Drivers often drive about five days a week.`,
  );
  vi.useRealTimers();
});

it("counts no day before a campaign starts", () => {
  vi.setSystemTime("2026-12-20T12:00:00Z");
  show({ over: { delivered_car_days: 0 }, startsAt: "2027-01-01T09:00:00Z" });
  // The campaign runs 10 days, 1 to 10 January.
  expect(hint()).toHaveTextContent(
    "Short by 200 car-days: at least 10 days beyond the current end",
  );
  cleanup();
  show({ over: { delivered_car_days: 150 }, startsAt: "2027-01-01T09:00:00Z" });
  expect(hint()).toHaveTextContent(
    "5 days with 10 cars driving make that up, and 10 days are left. Drivers",
  );
  vi.useRealTimers();
});

const need = (short_amount: string) => ({
  short_amount,
  limit_amount: "10.00",
  limit_needed_amount: "15.00",
});
const waiting = {
  status: "pending_funding",
  campaign_end_at: "2027-01-10T22:59:00Z",
  out_of_date: false,
  driver_pay: need("5.00"),
};
const outOfDate = { ...waiting, out_of_date: true };

it("says what waiting extra time waits for instead of offering another", () => {
  expect(show({ given: [outOfDate, waiting] })).toHaveTextContent(
    /once Finance raises the driver pay limit\. Finance must do that before the campaign ends, Sun 10 Jan(, 23:59)?\./,
  );
  expect(give()).toBeNull();
});

it("says the advertiser must pay the rest first when the price isn't paid in full", () => {
  const owing = { paid_amount: "60000.00", price_amount: "100000.00" };
  const panel = show({ given: [{ ...waiting, driver_pay: { ...need("5.00"), owing } }] });
  expect(panel).toHaveTextContent(
    /by itself after this\. ₦60,000(\.00)? of ₦100,000(\.00)? paid: the advertiser must pay the rest, then Finance must raise the driver pay limit before the campaign ends, Sun 10 Jan/,
  );
  expect(panel).not.toHaveTextContent(/raises the driver pay limit/);
});

it("sends covered extra time to Operations, not Finance", () => {
  const panel = show({ given: [{ ...waiting, driver_pay: need("0.00") }] });
  expect(panel).toHaveTextContent(
    /covers the free extra time now\. Operations must apply it on the Changes tab before the campaign ends, Sun 10 Jan/,
  );
  expect(panel).not.toHaveTextContent(/Finance/);
  expect(within(panel).getByRole("link", { name: "Open Changes" })).toHaveAttribute(
    "href",
    "/admin/campaigns/c1?tab=changes",
  );
});

const applies = "the free extra time can apply";
it.each([
  ["pending_admin", null, [waiting], "Operations must approve or reject it", applies],
  ["pending_funding", need("0.00"), [waiting], "Operations must apply it", applies],
  [
    "pending_funding",
    need("5.00"),
    [],
    "Finance must raise the driver pay limit",
    "Operations can give free extra time",
  ],
] as const)("puts the advertiser's own change first: %s, %#", (status, pay, given, who, next) => {
  const panel = show({ given: [...given], ownDateChange: { status, driver_pay: pay } });
  expect(panel).toHaveTextContent(
    `The advertiser asked to change the dates, and that goes first: ${who}. After that ${next}.`,
  );
  expect(panel).not.toHaveTextContent(/by itself|after the campaign ends/);
  expect(within(panel).getByRole("link", { name: "Open Changes" })).toBeVisible();
  expect(give()).toBeNull();
});

it("says extra time couldn't be applied once the dates changed, and offers it again", () => {
  const panel = show({ given: [outOfDate] });
  expect(panel).toHaveTextContent(
    /couldn't be applied, because the campaign's dates changed.*gives new time here/,
  );
  expect(panel).not.toHaveTextContent(/Finance|by itself/);
  expect(give()).toBeVisible();
});

it("says a finished campaign's shortfall can't be made up with time", () => {
  expect(show({ status: "finished" })).toHaveTextContent("extra time can't be given");
  expect(give()).toBeNull();
});

it("says which days are left out and what the company is not shown", () => {
  const panel = show({ over: { days_being_checked: 1, company_sees_less: true } });
  expect(panel).toHaveTextContent("1 day is still being checked and not counted yet.");
  expect(panel).toHaveTextContent(
    "You may tell them whether the guarantee was met, never the number or the difference.",
  );
});

it("gives no day counted to before a car has driven", () => {
  const panel = show({ over: { counted_to: null, delivered_car_days: 0 } });
  expect(panel).toHaveTextContent("Delivered0 car-daysShort by");
});

it("offers a retry when the count can't be read", () => {
  const panel = show({ count: undefined });
  expect(within(panel).getByRole("link")).toHaveAttribute("href", "/admin/campaigns/c1");
  expect(give()).toBeNull();
});
