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
  ...props
}: {
  over?: Partial<typeof count> | { counted_to: null };
  status?: string;
  waiting?: { campaign_end_at: string; out_of_date: boolean };
  canGive?: boolean;
  count?: undefined;
} = {}) {
  render(
    <GuaranteePanel
      campaign={{ id: "c1", status, end_at: "2027-01-10T22:59:00Z" } as never}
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
  expect(panel).toHaveTextContent("Delivered175 car-days");
  expect(panel).toHaveTextContent("Short by25 car-days");
  expect(panel).toHaveTextContent(/Counted to Sun,? 20 Dec\./);
  fireEvent.click(give()!);
  const dialog = within(screen.getByRole("dialog", { name: "Give free extra time" }));
  expect(
    dialog.getByText("Short by 25 car-days: 3 more days if 10 cars drive every day."),
  ).toBeVisible();
  expect(dialog.getByLabelText("New last day")).toHaveAttribute("min", "2027-01-10");
  expect(dialog.getByText("The company doesn't see this.")).toBeVisible();
});

it("offers no extra time when nothing is short", () => {
  expect(show({ over: { delivered_car_days: 201 } })).toHaveTextContent("Short byNothing");
  expect(give()).toBeNull();
});

it("offers it only to a login that may give it, and says who does", () => {
  expect(show({ canGive: false })).toHaveTextContent(/Operations gives free extra time/);
  expect(give()).toBeNull();
});

it("says what a waiting extension waits for instead of offering another", () => {
  const waiting = { campaign_end_at: "2027-01-10T22:59:00Z", out_of_date: false };
  expect(show({ waiting })).toHaveTextContent(
    /once Finance raises the driver pay limit\. Finance must do that before Sun 10 Jan(, 23:59)?, when the campaign ends\./,
  );
  expect(give()).toBeNull();
  cleanup();
  const panel = show({ waiting: { ...waiting, out_of_date: true } });
  expect(panel).toHaveTextContent(/can no longer be applied.*reject it on the Changes tab/);
  expect(panel).not.toHaveTextContent("Finance");
  expect(give()).toBeNull();
});

it("says a finished campaign's shortfall can't be made up with time", () => {
  expect(show({ status: "finished" })).toHaveTextContent("extra time can't be given");
  expect(give()).toBeNull();
});

it("says which days are left out and what the company is not shown", () => {
  const panel = show({ over: { days_being_checked: 1, company_sees_less: true } });
  expect(panel).toHaveTextContent("1 day is still being checked and not counted yet.");
  expect(panel).toHaveTextContent("Don't tell them the difference.");
});

it("says when no car has driven yet", () => {
  expect(show({ over: { counted_to: null } })).toHaveTextContent(
    "No car has driven on an earlier day yet.",
  );
});

it("offers a retry when the count can't be read", () => {
  const panel = show({ count: undefined });
  expect(within(panel).getByRole("link")).toHaveAttribute("href", "/admin/campaigns/c1");
  expect(give()).toBeNull();
});
