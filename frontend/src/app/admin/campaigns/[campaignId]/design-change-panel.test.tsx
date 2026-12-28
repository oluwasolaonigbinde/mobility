import { fireEvent, render, screen, within } from "@testing-library/react";
import type { ComponentProps } from "react";
import { expect, it, vi } from "vitest";

vi.mock("next/navigation", async (original) => ({
  ...(await original<typeof import("next/navigation")>()),
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
}));
vi.mock("../actions", () => ({
  closeDesignChangeAction: vi.fn(),
  finishDesignChangeAction: vi.fn(),
  startPrintingAction: vi.fn(),
}));
import { DesignChangePanel } from "./design-change-panel";

type Props = ComponentProps<typeof DesignChangePanel>;
type Change = Props["change"];
const show = (change: Partial<Props["change"]>, props: Partial<Props> = {}) =>
  render(
    <DesignChangePanel
      change={
        {
          id: "change",
          campaign_id: "campaign",
          created_at: "2026-12-18T09:00:00Z",
          printing_started_at: null,
          jobs_left: 0,
          close_block: null,
          ...change,
        } as Props["change"]
      }
      closed={false}
      canOperate
      {...props}
    />,
  );
const buttons = () => screen.queryAllByRole("button").map((button) => button.textContent);
const printed = { step: "changing_cars", printing_started_at: "2026-12-20T09:00:00Z" } as const;

type Case = [Change["step"], Change["close_block"], string, string | RegExp, string[]];
it.each<Case>([
  ["in_review", null, "In review", "Compliance checks the new design.", ["Close request"]],
  ["to_price", null, "To price", /^Finance sends a price/, ["Close request"]],
  ["priced", null, "Priced", /^The advertiser has the price/, ["Close request"]],
  ["awaiting_payment", "not_credited", "Awaiting payment", /after the full payment/, []],
  [
    "awaiting_payment",
    "money_held",
    "Awaiting payment",
    "Money was received, but printing can't start yet. Finance can say what is still owed.",
    [],
  ],
  [
    "awaiting_payment",
    null,
    "Awaiting payment",
    "Nothing is owed. Close this request.",
    ["Close request"],
  ],
  ["paid", "money_held", "Paid", "Ready to print.", ["Start printing"]],
])(
  "at %s (%s) says what it waits for and offers its steps",
  (step, block, label, wait, offered) => {
    show({ step, close_block: block });
    expect(screen.getByText(label)).toBeVisible();
    expect(screen.getByText(wait)).toBeVisible();
    expect(buttons()).toEqual(offered);
  },
);

it("counts the offers and cars left, and offers Finish only when none is", () => {
  const { unmount } = show({ ...printed, jobs_left: 3 });
  expect(screen.getByText("Still on the old design")).toBeVisible();
  expect(screen.getByText("3")).toBeVisible();
  expect(buttons()).toEqual([]);
  unmount();
  show(printed);
  expect(buttons()).toEqual(["Finish change"]);
});

it("asks for the reason the advertiser will see before closing", () => {
  show({ step: "in_review" });
  fireEvent.click(screen.getByRole("button", { name: "Close request" }));
  const dialog = within(screen.getByRole("dialog", { name: "Close this request?" }));
  expect(dialog.getByLabelText(/^Reason/)).toBeRequired();
  expect(dialog.getByText("The advertiser sees this.")).toBeVisible();
});

it.each<[Change["step"], Change["close_block"], string, string[]]>([
  [
    "paid",
    "money_held",
    "Money was received for it, so this request stays open unless Finance returns the money.",
    [],
  ],
  [
    "awaiting_payment",
    "not_credited",
    "Close this request once Finance has cleared its price.",
    [],
  ],
  ["awaiting_payment", null, "Close this request.", ["Close request"]],
  ["priced", null, "Close this request.", ["Close request"]],
])(
  "offers no printing once the campaign has ended at %s (%s), and says what comes next",
  (step, block, next, offered) => {
    show({ step, close_block: block }, { closed: true });
    expect(
      screen.getByText(`This campaign has ended, so the new design can't be printed. ${next}`),
    ).toBeVisible();
    expect(buttons()).toEqual(offered);
  },
);

it("never says every car is changed when the campaign ended during printing", () => {
  show(printed, { closed: true });
  expect(screen.getByText("Printing started", { selector: ".staff-chip" })).toBeVisible();
  expect(
    screen.getByText(
      "This campaign has ended, so no more cars change to the new design. Finish the change.",
    ),
  ).toBeVisible();
  expect(document.body).not.toHaveTextContent(/Every car|Offers and cars/);
  fireEvent.click(screen.getByRole("button", { name: "Finish change" }));
  expect(screen.getByText("No current offer or job is left on the old design.")).toBeVisible();
});

it("offers nothing to other departments, or once it is over", () => {
  const { unmount } = show({ step: "paid" }, { canOperate: false });
  expect(buttons()).toEqual([]);
  unmount();
  show({ step: "closed", closed_at: "2026-12-21T09:00:00Z", close_reason: "Not needed" });
  expect(screen.getByText("Not needed")).toBeVisible();
  expect(buttons()).toEqual([]);
});

it("names the design unless its name is only the panel's own", () => {
  const { unmount } = show({ step: "paid" }, { design: "Rainy season" });
  expect(screen.getByText("Rainy season")).toBeVisible();
  unmount();
  show({ step: "paid" }, { design: "New design" });
  expect(screen.getAllByText("New design")).toHaveLength(1);
  expect(screen.queryByText("Design")).toBeNull();
});
