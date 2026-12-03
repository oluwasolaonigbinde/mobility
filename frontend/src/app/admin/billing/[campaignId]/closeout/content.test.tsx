import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import MoneyCloseoutPage from "./content";
const api = vi.hoisted(() => vi.fn());
vi.mock("../../../payouts/batches/batch-api", () => ({ batchApi: api }));
const props = {
  params: Promise.resolve({ campaignId: "campaign" }),
  searchParams: Promise.resolve({}),
};
const position = {
  campaign_name: "Named campaign",
  items: [],
  cancellation: null,
  settlements: [],
  total: 0,
  settlements_total: 0,
  external_blockers: ["Physical removal requires evidence"],
};

describe("recorded campaign money position", () => {
  it.each(["0.00", "60.00"])(
    "shows refund still due and only positive owed back (%s)",
    async (owedBack) => {
      api.mockResolvedValue({
        ...position,
        cancellation: {
          cutoff_at: "2026-09-14T10:00:00Z",
          disposition: "cash_refund_due",
          currency: "NGN",
          refundable_amount: "100.00",
          refund_still_due: "40.00",
          owed_back: owedBack,
        },
      });
      render(await MoneyCloseoutPage(props));
      expect(screen.getByText("Recorded refundable amount: ₦100.00")).toBeVisible();
      expect(screen.getByText("Refund still due: ₦40.00")).toBeVisible();
      expect(Boolean(screen.queryByText(/Owed back by the advertiser/))).toBe(owedBack !== "0.00");
      if (owedBack !== "0.00")
        expect(screen.getByText("Owed back by the advertiser: ₦60.00")).toBeVisible();
    },
  );
  it("says the refund position is not available for an older cancellation", async () => {
    api.mockResolvedValue({
      ...position,
      cancellation: {
        cutoff_at: "2026-09-14T10:00:00Z",
        disposition: "cash_refund_due",
        currency: "NGN",
        refundable_amount: "100.00",
        refund_still_due: null,
        owed_back: null,
      },
    });
    render(await MoneyCloseoutPage(props));
    expect(screen.getByText("Recorded refundable amount: ₦100.00")).toBeVisible();
    expect(screen.getByText("Refund still due: Not available for this cancellation")).toBeVisible();
    expect(screen.queryByText(/Owed back by the advertiser/)).toBeNull();
  });
  beforeEach(() => vi.resetAllMocks());
  it("does not infer cancellation, settlements or completion from an empty position", async () => {
    api.mockResolvedValue(position);
    render(await MoneyCloseoutPage(props));
    expect(screen.getByText("No cancellation has been recorded.")).toBeVisible();
    expect(screen.getByText("No settlement has been recorded on this page.")).toBeVisible();
    expect(screen.queryByText(/do not confirm physical removal/)).not.toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });
  it("shows verified cash and provider exposure without a debt balance", async () => {
    api.mockResolvedValue({
      ...position,
      total: 60,
      settlements_total: 60,
      cancellation: {
        cutoff_at: "2026-09-14T10:00:00Z",
        disposition: "refund_recorded",
        currency: "NGN",
        refundable_amount: "12.03",
        refund_still_due: "0.00",
        owed_back: "0.00",
      },
      settlements: [
        {
          id: "settlement",
          disposition: "refund_recorded",
          amount: "12.03",
          currency: "NGN",
          recorded_at: "2026-09-14T10:00:00Z",
        },
      ],
      items: [
        {
          driver_profile_id: "driver",
          driver_name: "Ada Driver",
          currency: "NGN",
          earned_net: "100.07",
          not_released: "10.01",
          unbatched_available: "20.01",
          reserved: "30.02",
          in_flight: "40.03",
          terminal_failed: "0.00",
          cash_paid: "10.01",
          provider_verified_paid: "20.02",
        },
      ],
    });
    render(await MoneyCloseoutPage({ ...props, searchParams: Promise.resolve({ page: "1" }) }));
    expect(api).toHaveBeenCalledWith("/campaigns/campaign/position?limit=25&offset=25");
    expect(screen.getByText("Total paid: ₦10.01")).toBeVisible();
    expect(screen.getByText("Of that, by transfer: ₦20.02")).toBeVisible();
    expect(screen.getByText("Waiting for a payment result: ₦40.03")).toBeVisible();
    expect(screen.getByText("Not released yet: ₦10.01")).toBeVisible();
    expect(screen.getByText("Saved, not sent yet: ₦30.02")).toBeVisible();
    expect(screen.queryByText(/Waiting for approval/)).not.toBeInTheDocument();
    expect(
      screen.queryByText(/Recorded pay totals count each credit once/),
    ).not.toBeInTheDocument();
    expect(screen.queryByText(/Amount the driver owes/)).toBeNull();
    expect(screen.queryByText("Physical removal requires evidence")).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Next" })).toHaveAttribute(
      "href",
      "/admin/campaigns/campaign?tab=money&drawer=closeout&page=2",
    );
  });
});
