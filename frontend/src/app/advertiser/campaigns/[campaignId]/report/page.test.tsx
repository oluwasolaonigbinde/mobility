import { render, screen } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { ApiError } from "@/lib/api/errors";
const open = () =>
  CampaignReportPage({
    params: Promise.resolve({ campaignId: "campaign" }),
    searchParams: Promise.resolve({}),
  });
const mocks = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock("@/lib/api/client", () => ({ createApiClient: () => ({ GET: mocks.get }) }));
vi.mock("@/lib/auth/session", () => ({ getSessionToken: async () => "session" }));
vi.mock("@/lib/auth/current-user", () => ({
  requireRole: async () => ({
    user: { id: "owner" },
    advertiser_organization: { id: "company" },
  }),
}));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("not-found");
  },
  redirect: (path: string) => {
    throw new Error(`redirect:${path}`);
  },
}));
vi.mock("../../../reports/report-list", () => ({
  Reports: ({
    campaignId,
    campaigns,
    title,
    noCampaigns,
  }: {
    campaignId: string;
    campaigns: { id: string; start: string; end: string }[];
    title: string;
    noCampaigns: string;
  }) => (
    <p data-testid="reports">
      {title} {campaignId}:{" "}
      {campaigns.length ? `${campaigns[0]!.start} to ${campaigns[0]!.end}` : noCampaigns}
    </p>
  ),
}));
import CampaignReportPage from "./page";

beforeEach(() => {
  vi.clearAllMocks();
});
it("binds the report form to the campaign returned by the owned read", async () => {
  mocks.get.mockResolvedValue({
    data: {
      id: "campaign",
      name: "Lagos launch",
      status: "active",
      start_at: "2026-01-01T08:00:00Z",
      end_at: "2026-02-01T08:00:00Z",
    },
  });
  render(await open());
  expect(screen.getByTestId("reports")).toHaveTextContent(
    "Lagos launch campaign: 2026-01-01 to 2026-02-01",
  );
  expect(mocks.get).toHaveBeenCalledWith("/api/v1/advertiser/campaigns/{campaign_id}", {
    params: { path: { campaign_id: "campaign" } },
  });
});
it.each([
  ["approved", "Reports are available once your campaign starts."],
  ["cancelled", "This campaign was cancelled before it started, so it has no reports."],
])("offers no report on a %s campaign that never ran", async (status, words) => {
  mocks.get.mockResolvedValue({
    data: { id: "campaign", name: "Later", status, start_at: "2099-01-01T08:00:00Z", end_at: null },
  });
  render(await open());
  expect(screen.getByTestId("reports")).toHaveTextContent(words);
});
it("treats a foreign or missing campaign as not found", async () => {
  mocks.get.mockRejectedValue(new ApiError(404, { code: "NOT_FOUND", message: "Not found" }));
  await expect(open()).rejects.toThrow("not-found");
});
it("gives an explicit retry state on an unavailable service", async () => {
  mocks.get.mockRejectedValue(new ApiError(503, { code: "UNAVAILABLE", message: "Unavailable" }));
  render(await open());
  expect(screen.getByText(/^Your reports couldn't be loaded\./)).toBeInTheDocument();
});
