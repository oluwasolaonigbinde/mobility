import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
const { get } = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock("@/lib/api/client", () => ({ createApiClient: () => ({ GET: get }) }));
vi.mock("@/lib/auth/session", () => ({ getSessionToken: async () => "token" }));
vi.mock("../payouts/rules/daily-rate-panel", () => ({ DailyRatePanel: () => <p>Daily editor</p> }));
import Section from "./pay-terms-section";
import { readPayTerms } from "./pay-terms-read";
const current = {
  id: "revision",
  payout_rule_id: "rule",
  effective_from: "2026-01-01T00:00:00Z",
  formula_version: "payout_v4",
  daily_rate_naira: "10000.00",
  daily_target_miles: "70.000",
  shortfall_strategy: "proportional",
  minimum_miles: "0",
  outside_area_weight: "0",
  currency: "NGN",
};
function mock(version = "payout_v4", revision: Record<string, unknown> | undefined = current) {
  get.mockImplementation(async (path, options) => {
    if (path.endsWith("/payout-rules"))
      return {
        data: {
          items: [{ id: "rule", status: "active", formula_version: version, currency: "NGN" }],
        },
      };
    if (path.endsWith("/revisions"))
      return {
        data: {
          items:
            revision &&
            (!options.params.query.effective_before ||
              Date.parse(String(revision.effective_from)) <=
                Date.parse(options.params.query.effective_before))
              ? [revision]
              : [],
          total:
            revision &&
            (!options.params.query.effective_before ||
              Date.parse(String(revision.effective_from)) <=
                Date.parse(options.params.query.effective_before))
              ? 1
              : 0,
        },
      };
    throw Error("Unexpected read");
  });
}
describe("Current Pay terms", () => {
  beforeEach(() => vi.clearAllMocks());
  it("shows current daily amount and target before a collapsed editor and uses the same readiness result", async () => {
    mock();
    const terms = await readPayTerms("campaign");
    expect(terms?.ready).toBe(true);
    render(await Section({ campaignId: "campaign" }));
    expect(screen.getByText(/10,000.*per day for 70 miles/)).toBeVisible();
    // A labelled value like the Invoice and Quotation cards, not a large line of its own.
    expect(screen.getByText(/10,000.*per day for 70 miles/).closest("dd")).not.toBeNull();
    expect(screen.getByText("Current terms").tagName).toBe("DT");
    expect(screen.getByText("Change pay terms").closest("details")).not.toHaveAttribute("open");
    expect(screen.queryByText("Legacy editor")).toBeNull();
    const query = get.mock.calls.find(
      ([p, o]) => p.endsWith("/revisions") && o.params.query.effective_before,
    )?.[1].params.query;
    expect(query.limit).toBe(1);
    expect(query.effective_before).toBeTruthy();
    expect(get.mock.calls.some(([path]) => path.endsWith("/payout-v4/status"))).toBe(false);
  });
  it("future-only terms never tick the launch checklist", async () => {
    mock("payout_v4", { ...current, effective_from: "2099-01-01T00:00:00Z" });
    expect(await readPayTerms("campaign")).toMatchObject({
      ready: false,
      startsAt: "2099-01-01T00:00:00Z",
    });
  });
  it("keeps incomplete revisions out of the offer flow", async () => {
    mock("payout_v4", { ...current, minimum_miles: null });
    expect(await readPayTerms("campaign")).toMatchObject({ ready: false });
  });
  it("keeps pay terms visible without the editor when editing is disabled", async () => {
    mock();
    render(await Section({ campaignId: "campaign", editable: false }));
    expect(screen.getByText(/10,000.*per day for 70 miles/)).toBeVisible();
    expect(screen.queryByText("Change pay terms")).toBeNull();
  });
  it("failed current reads show one section failure", async () => {
    get.mockRejectedValue(new Error("offline"));
    render(await Section({ campaignId: "campaign" }));
    expect(screen.getByRole("alert")).toHaveTextContent("Couldn't load this section — try again");
  });
});
