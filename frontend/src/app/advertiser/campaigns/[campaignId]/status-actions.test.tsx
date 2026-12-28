import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("./actions", () => ({ submitCampaignForReviewAction: vi.fn() }));

import { StatusActions } from "./status-actions";

const CAMPAIGN_ID = "00000000-0000-4000-8000-00000000000a";
const EDIT_HREF = `/advertiser/campaigns/${CAMPAIGN_ID}/edit`;
const MAP_HREF = `/advertiser/campaigns/${CAMPAIGN_ID}/map`;

describe("StatusActions", () => {
  it("offers only editing while something review needs is missing", () => {
    render(<StatusActions campaignId={CAMPAIGN_ID} status="draft" ready={false} />);
    expect(screen.queryByRole("button", { name: "Submit for review" })).toBeNull();
    expect(screen.getByRole("link", { name: "Edit details" })).toBeVisible();
    expect(screen.getByRole("link", { name: "Edit areas" })).toBeVisible();
  });

  it("leads from a rejected campaign to its details and its areas", () => {
    render(<StatusActions campaignId={CAMPAIGN_ID} status="rejected" ready />);

    expect(screen.getByRole("link", { name: "Edit details" })).toHaveAttribute("href", EDIT_HREF);
    expect(screen.getByRole("link", { name: "Edit areas" })).toHaveAttribute("href", MAP_HREF);
    expect(screen.getByRole("button", { name: "Resubmit for review" })).toBeInTheDocument();
  });

  it("offers both for a draft", () => {
    render(<StatusActions campaignId={CAMPAIGN_ID} status="draft" ready />);

    expect(screen.getByRole("link", { name: "Edit details" })).toHaveAttribute("href", EDIT_HREF);
    expect(screen.getByRole("link", { name: "Edit areas" })).toHaveAttribute("href", MAP_HREF);
  });
});
