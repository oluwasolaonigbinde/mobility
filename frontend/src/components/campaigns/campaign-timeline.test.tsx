import { fireEvent, render, screen, within } from "@testing-library/react";
import { expect, it } from "vitest";
import { CampaignTimeline } from "./campaign-timeline";

it("lists the running campaign first, then the scheduled and the finished one", () => {
  const campaign = {
    id: "one",
    name: "Running",
    status: "active",
    start_at: "2026-10-01T10:00Z",
    end_at: "2026-11-30T10:00Z",
  };
  render(
    <CampaignTimeline
      campaigns={[
        {
          ...campaign,
          id: "later",
          name: "Scheduled",
          status: "approved",
          start_at: "2026-12-01T10:00Z",
          end_at: "2026-12-30T10:00Z",
        },
        campaign,
        {
          ...campaign,
          id: "old",
          name: "Finished",
          status: "finished",
          start_at: "2026-09-01T10:00Z",
          end_at: "2026-09-30T10:00Z",
        },
        { ...campaign, id: "draft", name: "Draft", status: "draft" },
        { ...campaign, id: "undated", name: "Undated", start_at: null },
      ]}
    />,
  );
  const timeline = screen.getByLabelText("Campaign timeline");
  expect(
    within(timeline)
      .getAllByRole("link")
      .map((link) => link.textContent),
  ).toEqual(["Running", "Scheduled", "Finished"]);
  expect(within(timeline).getByRole("link", { name: "Running" })).toHaveAttribute(
    "href",
    "/advertiser/campaigns/one",
  );
  expect(timeline).toHaveTextContent("30 Nov 2026");
  // Running is the normal state here; the others say theirs.
  const rows = within(timeline).getAllByRole("listitem");
  expect(rows[0]).not.toHaveTextContent("RunningRunning");
  expect(rows[1]).toHaveTextContent("Approved");
  expect(rows[2]).toHaveTextContent("Finished");
  expect(within(timeline).queryByText("Draft")).toBeNull();
  expect(within(timeline).queryByText("Undated")).toBeNull();
});
const finished = (month: number) => ({
  id: String(month),
  name: `Month ${month}`,
  status: "finished",
  start_at: `2026-0${month}-01T10:00Z`,
  end_at: `2026-0${month}-20T10:00Z`,
});
it.each([[[]], [[finished(1)]]])("adds nothing to a list of fewer than two", (campaigns) => {
  const { container } = render(<CampaignTimeline campaigns={campaigns} />);
  expect(container).toBeEmptyDOMElement();
});
it("shows the five latest and the rest after Show more", () => {
  render(<CampaignTimeline campaigns={[1, 2, 3, 4, 5, 6, 7].map(finished)} />);
  expect(screen.getAllByRole("link").map((link) => link.textContent)).toEqual(
    [7, 6, 5, 4, 3].map((month) => `Month ${month}`),
  );
  fireEvent.click(screen.getByRole("button", { name: "Show more" }));
  expect(screen.getAllByRole("link")).toHaveLength(7);
  expect(screen.queryByRole("button", { name: "Show more" })).toBeNull();
});
