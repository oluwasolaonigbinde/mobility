import { render, screen } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { ApiError } from "@/lib/api/errors";
const mocks = vi.hoisted(() => ({ read: vi.fn(), get: vi.fn(), editor: vi.fn() }));
vi.mock("@/lib/api/client", () => ({ createApiClient: () => ({ GET: mocks.get }) }));
vi.mock("@/lib/api/audit-batch2", () => ({ readCampaignPerformance: mocks.read }));
vi.mock("@/lib/auth/session", () => ({ getSessionToken: async () => "session" }));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("not-found");
  },
  redirect: (path: string) => {
    throw new Error(`redirect:${path}`);
  },
}));
vi.mock("./zones-editor", () => ({
  ZonesEditor: (props: { zones: unknown[]; editable: boolean }) => {
    mocks.editor(props);
    return <p>{props.editable ? "Editing enabled" : "Saved areas"}</p>;
  },
}));
import CampaignMapPage from "./page";
const campaignId = "00000000-0000-4000-8000-000000000001";
const area = { id: "area", campaign_id: campaignId, name: "Chosen area", zone_type: "target" };
const avoid = { id: "avoid", campaign_id: campaignId, name: "Avoid here", zone_type: "exclusion" };
const report = {
  campaign_id: campaignId,
  areas: [],
  completeness: "Current campaign results",
  uncertainty: "Estimated views",
};
const page = () => CampaignMapPage({ params: Promise.resolve({ campaignId }) });
function campaignWith(status: string, items: unknown[] = [area, avoid]) {
  mocks.get.mockImplementation(async (path: string) => ({
    data: path.endsWith("/zones")
      ? { items, total: items.length }
      : { id: campaignId, name: "Abuja", status },
  }));
}
beforeEach(() => {
  vi.resetAllMocks();
  campaignWith("active");
  mocks.read.mockResolvedValue({ data: report });
});
it("draws every saved area on the map, then lists results by area", async () => {
  const { container } = render(await page());
  expect(screen.getByRole("heading", { level: 1, name: "Map" })).toBeInTheDocument();
  expect(screen.getByText("Saved areas")).toBeInTheDocument();
  expect(mocks.editor).toHaveBeenCalledWith(
    expect.objectContaining({ campaignId, zones: [area, avoid], editable: false }),
  );
  expect(screen.getByText(/Area results aren’t available/)).toBeInTheDocument();
  expect(screen.getByText("Full weeks only.")).toBeInTheDocument();
  const zoneReads = mocks.get.mock.calls.filter(
    (call) => call[0] === "/api/v1/advertiser/campaigns/{campaign_id}/zones",
  );
  expect(zoneReads.length).toBeGreaterThan(0);
  expect(zoneReads.every((call) => call[1].params.query.zone_type === undefined)).toBe(true);
  expect(container).not.toHaveTextContent(/rank|heatmap|disclosure|synthetic|basemap|calibration/i);
});
it.each(["draft", "rejected", "pending_review", "active"])(
  "lets the advertiser change areas only while a %s campaign can be edited",
  async (status) => {
    campaignWith(status);
    render(await page());
    if (["draft", "rejected"].includes(status)) {
      expect(screen.getByText(/Draw the areas where/)).toBeVisible();
      expect(screen.getByText("Editing enabled")).toBeVisible();
    } else {
      expect(screen.queryByText(/Draw the areas/)).toBeNull();
      expect(
        screen.getByText("These are the areas for your advert and the places cars should avoid."),
      ).toBeVisible();
      expect(screen.getByText("Saved areas")).toBeVisible();
    }
  },
);
it("shows only the returned safe area names, independent of geometry position", async () => {
  mocks.read.mockResolvedValue({
    data: {
      ...report,
      areas: [
        {
          area_id: "safe-other-id",
          name: "Safe area name",
          trip_count: 3,
          modelled_potential_contacts: "120",
        },
      ],
    },
  });
  render(await page());
  expect(screen.getByRole("rowheader", { name: "Safe area name" })).toBeInTheDocument();
  expect(screen.getByRole("columnheader", { name: "Trips passed" })).toBeInTheDocument();
});
it("does not draw foreign geometry or claim it is empty", async () => {
  campaignWith("active", [{ ...area, campaign_id: "other" }]);
  render(await page());
  expect(screen.getByRole("status", { name: "Areas unavailable" })).toBeInTheDocument();
  expect(mocks.editor).not.toHaveBeenCalled();
});
it("keeps the areas when results are temporarily unavailable", async () => {
  mocks.read.mockRejectedValue(new ApiError(503, { code: "UNAVAILABLE", message: "private" }));
  render(await page());
  expect(screen.getByText("Saved areas")).toBeInTheDocument();
  expect(screen.getByRole("status", { name: "Area results unavailable" })).toBeInTheDocument();
});
it("rejects a foreign campaign report", async () => {
  mocks.read.mockResolvedValue({ data: { ...report, campaign_id: "other" } });
  await expect(page()).rejects.toThrow("not-found");
});
it("treats a missing campaign as not found", async () => {
  mocks.get.mockRejectedValue(new ApiError(404, { code: "NOT_FOUND", message: "missing" }));
  await expect(page()).rejects.toThrow("not-found");
});
it("is not found when the campaign cannot be read, and passes other failures on", async () => {
  mocks.get.mockRejectedValue(
    new ApiError(404, { code: "NOT_FOUND", message: "Campaign was not found" }),
  );
  await expect(page()).rejects.toThrow("not-found");
  mocks.get.mockRejectedValue(new Error("network"));
  await expect(page()).rejects.toThrow("network");
});
it("is not found when the results belong to another campaign", async () => {
  mocks.read.mockResolvedValue({ data: { ...report, campaign_id: "another" } });
  await expect(page()).rejects.toThrow("not-found");
});
