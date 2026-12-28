import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import type { ActivityRow } from "@/lib/staff/activity";
import { ActivityList } from "./activity-list";

const row = (id: string, action: string, extra: Partial<ActivityRow> = {}): ActivityRow =>
  ({
    id,
    action,
    occurred_at: "2026-11-30T09:00:00Z",
    actor: { kind: "staff", name: "Efe Okoro" },
    details: {},
    ...extra,
  }) as ActivityRow;

const list = (items: ActivityRow[], offset = 0, total = items.length) =>
  render(
    <ActivityList
      page={{ items, total }}
      offset={offset}
      retryHref="/admin/drivers/d1?tab=activity"
      hrefFor={(next) => `/admin/drivers/d1?tab=activity&offset=${next}`}
    />,
  );

it("words known actions, leaves out unknown ones and names who did it", () => {
  list([
    row("1", "driver_account_setup.sent_on_approval"),
    row("2", "made_up.action"),
    row("3", "auth.driver_account_setup.completed", { actor: { kind: "driver", name: null } }),
  ]);
  const items = screen.getAllByRole("listitem");
  expect(items).toHaveLength(2);
  expect(items[0]).toHaveTextContent("Setup link sent on approval");
  expect(items[0]).toHaveTextContent("Efe Okoro");
  expect(items[1]).toHaveTextContent("Driver");
  expect(screen.queryByText(/made_up/)).toBeNull();
});

it("names Cardvert for what no person did", () => {
  list([
    row("1", "billing.invoice.issued", { actor: { kind: "system", name: "Cardvert" } }),
    row("2", "billing.invoice.issued", { actor: { kind: "system", name: null } }),
  ]);
  const items = screen.getAllByRole("listitem");
  expect(items).toHaveLength(2);
  for (const item of items) {
    expect(item).toHaveTextContent("Cardvert");
    expect(item).not.toHaveTextContent("System");
  }
});

it("says when there is no activity, and when it could not be read", () => {
  list([]);
  expect(screen.getByText("No activity yet.")).toBeVisible();
  render(<ActivityList page={undefined} offset={0} retryHref="/r" hrefFor={() => "/r"} />);
  expect(screen.getByRole("alert")).toHaveTextContent("Couldn't load the activity.");
});

it("tells a withdrawn offer from a cancelled job", () => {
  list([
    row("1", "admin.campaign_assignment.withdrawn", {
      details: { status_before: "offered", status_after: "cancelled" },
    }),
    row("2", "admin.campaign_assignment.cancelled", {
      details: { status_before: "accepted", status_after: "cancelled" },
    }),
  ]);
  const items = screen.getAllByRole("listitem");
  expect(items[0]).toHaveTextContent("Offer withdrawn");
  expect(items[1]).toHaveTextContent("Car removed from campaign");
  expect(items[1]).not.toHaveTextContent("offer");
});

it("names the campaign a row is about only when asked", () => {
  const rows = [
    row("1", "admin.campaign.paused", { campaign: { id: "c1", name: "Lekki launch" } }),
    row("2", "admin.campaign.resumed"),
  ];
  const { unmount } = list(rows);
  expect(screen.queryByRole("link", { name: "Lekki launch" })).toBeNull();
  unmount();
  render(
    <ActivityList
      page={{ items: rows, total: 2 }}
      offset={0}
      retryHref="/r"
      hrefFor={() => "/r"}
      campaigns
    />,
  );
  expect(screen.getByRole("link", { name: "Lekki launch" })).toHaveAttribute(
    "href",
    "/admin/campaigns/c1",
  );
  expect(screen.getAllByRole("link")).toHaveLength(1);
});

it("says nothing twice: a status move or a reason only where the words leave it out", () => {
  const moved = (before: string, after: string, extra = {}) => ({
    details: { status_before: before, status_after: after, ...extra },
  });
  list([
    row("1", "admin.campaign_creative.approved", moved("pending_review", "approved")),
    row("2", "admin.driver_profile.updated", moved("active", "suspended")),
    row("3", "admin.fraud_flag.resolved", moved("open", "dismissed")),
  ] as ActivityRow[]);
  const items = screen.getAllByRole("listitem");
  expect(items[0]).not.toHaveTextContent(" to ");
  // The only trace of who suspended a driver, or of how a review ended.
  expect(items[1]).toHaveTextContent("Active to Suspended");
  expect(items[2]).toHaveTextContent(" to Cleared");
  for (const item of items) expect(item).not.toHaveTextContent("·");
});

it("names Terrax Media staff when the person isn't recorded, with the day and time", () => {
  list([row("1", "admin.fraud_flag.resolved", { actor: { kind: "staff", name: null } })]);
  expect(screen.getByRole("listitem")).toHaveTextContent(
    /Terrax Media staff, Mon 30 Nov(?: 2026)?, 10:00$/,
  );
});
