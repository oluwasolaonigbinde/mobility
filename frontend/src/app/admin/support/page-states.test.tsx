import { render, screen, within } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { ApiError } from "@/lib/api/errors";

const { get } = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock("@/lib/api/client", () => ({ createApiClient: () => ({ GET: get }) }));
vi.mock("@/lib/auth/session", () => ({ getSessionToken: async () => "token" }));
vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/navigation")>()),
  useRouter: () => ({ refresh: vi.fn() }),
}));
vi.mock("../hub-drawer", () => ({
  HubDrawer: ({ children, closeHref }: { children: ReactNode; closeHref: string }) => (
    <section aria-label="Drawer">
      <a href={closeHref}>Close</a>
      {children}
    </section>
  ),
}));
vi.mock("../operation-form", () => ({
  OperationForm: ({ id }: { id: string }) => <button>Record outcome {id}</button>,
}));
vi.mock("@/components/complaints/forms", () => ({
  ComplaintMessageForm: () => <button>Send reply</button>,
  ComplaintUpdateForm: () => <button>Save assignment</button>,
}));
vi.mock("@/lib/complaints/actions", () => ({
  replyToComplaintAction: vi.fn(),
  updateComplaintAction: vi.fn(),
}));
vi.mock("../campaigns/[campaignId]/cancel-campaign-form", () => ({
  CancelCampaignForm: ({
    campaignName,
    complaintId,
  }: {
    campaignName: string;
    complaintId?: string;
  }) => (
    <button>
      Cancel {campaignName} for {complaintId}
    </button>
  ),
}));
import Support from "./page";

const complaint = {
  id: "complaint",
  category: "pay_or_payout",
  status: "open",
  party_name: "Dayo Driver",
  raised_by_user_id: "user",
  advertiser_organization_id: null,
  last_message_at: "2026-09-03T07:15:00Z",
  messages: [
    {
      id: "message",
      author_name: "Dayo Driver",
      sent_at: "2026-09-03T07:15:00Z",
      body: "Paid short",
    },
  ],
};
const task = {
  id: "task",
  driver_profile_id: "driver",
  driver_name: "Ada Driver",
  masked_phone: "+234 *** *** 1234",
  purpose: "activity_follow_up",
  status: "open",
  created_at: "2026-09-14T10:00:00Z",
  completed_at: null,
  completion_outcome: null,
};
const page = (query: Record<string, string> = {}) =>
  Support({ searchParams: Promise.resolve(query) });

type Routes = Record<string, unknown>;
const serve = (routes: Routes, fallback: unknown = { items: [], total: 0 }) =>
  get.mockImplementation(async (path: string) => {
    const value = path in routes ? routes[path] : fallback;
    if (value instanceof Error) throw value;
    return { data: value };
  });
const LIST = "/api/v1/admin/complaints";
const ONE = "/api/v1/admin/complaints/{complaint_id}";
const TASKS = "/api/v1/admin/manual-driver-contact-tasks";
const PHONE = "/api/v1/admin/phone-verification-challenges";
const USERS = "/api/v1/admin/users";
const offline = () => new ApiError(503, { code: "unavailable", message: "down" });

beforeEach(() => {
  get.mockReset();
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
});

it.each([
  ["answered", "Waiting on them"],
  ["resolved", "Resolved"],
  ["all", "All"],
])("asks for %s requests and marks that filter", async (status, label) => {
  serve({ [LIST]: { items: [], total: 0 } });
  render(await page({ status, offset: "abc" }));
  expect(get).toHaveBeenCalledWith(LIST, {
    params: {
      query: {
        limit: 25,
        offset: 0,
        status: status === "all" ? undefined : status,
        user_id: undefined,
        organization_id: undefined,
      },
    },
  });
  expect(
    within(screen.getByRole("navigation", { name: "Request status" })).getByRole("link", {
      name: label,
    }),
  ).toHaveAttribute("aria-current", "page");
  expect(screen.getByText("No requests match these filters.")).toBeVisible();
});

it("shows the list as unavailable when it fails or a row has no name", async () => {
  serve({ [LIST]: offline() });
  const first = render(await page());
  expect(screen.getByRole("alert")).toHaveTextContent("Couldn't load this section");
  first.unmount();
  serve({ [LIST]: { items: [{ ...complaint, party_name: null }], total: 1 } });
  render(await page());
  expect(screen.getByRole("alert")).toBeVisible();
  expect(screen.queryByText("No requests match these filters.")).toBeNull();
});

it("shows a conversation without the assignment form when staff can't be listed", async () => {
  serve({ [LIST]: { items: [complaint], total: 1 }, [ONE]: complaint, [USERS]: offline() });
  render(await page({ complaint: "complaint" }));
  const drawer = within(screen.getByRole("region", { name: "Drawer" }));
  expect(drawer.getByRole("heading", { name: /Dayo Driver/ })).toBeVisible();
  expect(drawer.getByText("Paid short")).toBeVisible();
  expect(drawer.getByRole("button", { name: "Send reply" })).toBeVisible();
  expect(drawer.queryByRole("button", { name: "Save assignment" })).toBeNull();
  expect(drawer.getByRole("alert")).toBeVisible();
});

it("hides a conversation that another person raised when the list is scoped to one login", async () => {
  serve({ [ONE]: complaint });
  render(await page({ complaint: "complaint", user_id: "someone-else" }));
  expect(screen.getByText("Conversation not found for these filters.")).toBeVisible();
});

it("pages the phone checks and contact tasks, naming an unnamed driver plainly", async () => {
  serve({
    [PHONE]: {
      items: [{ id: "ch", driver_profile_id: "d2", driver_name: null, masked_phone: "+234••••9" }],
      total: 30,
    },
    [TASKS]: { items: [task], total: 40 },
  });
  render(await page({ tab: "contact", driver_profile_id: "driver" }));
  expect(screen.getByRole("link", { name: "Driver" })).toHaveAttribute("href", "/admin/drivers/d2");
  const nexts = screen.getAllByRole("link", { name: /Next/ });
  expect(nexts).toHaveLength(2);
  for (const next of nexts) {
    expect(next.getAttribute("href")).toContain("offset=25");
    expect(next.getAttribute("href")).toContain("driver_profile_id=driver");
  }
  expect(screen.getByRole("link", { name: /Ada Driver/ })).toHaveAttribute(
    "href",
    expect.stringContaining("task=task"),
  );
});

it("says when there is no phone check or contact task, and when phone checks can't be read", async () => {
  serve({ [PHONE]: offline() });
  render(await page({ tab: "contact" }));
  expect(screen.getAllByRole("alert")).toHaveLength(1);
  expect(screen.getByText("No contact tasks match these filters.")).toBeVisible();
  expect(screen.queryByText("No phone check to record.")).toBeNull();
});

it.each([
  ["reached", "Outcome: Reached"],
  ["attempted", "Outcome: Tried, no answer"],
  ["failed", "Outcome: Couldn't reach"],
  [null, "Outcome: Not recorded"],
])("shows a completed task's outcome (%s) as recorded history", async (outcome, words) => {
  const done = {
    ...task,
    status: "completed",
    completed_at: "2026-09-15T10:00:00Z",
    completion_outcome: outcome,
  };
  serve({ [TASKS]: { items: [done], total: 1 } });
  render(await page({ tab: "contact", task: "task" }));
  const drawer = within(screen.getByRole("region", { name: "Drawer" }));
  expect(drawer.getByText(new RegExp(words))).toBeVisible();
  expect(drawer.getByText("Recorded history.")).toBeVisible();
  expect(drawer.queryByRole("button", { name: /Record outcome/ })).toBeNull();
});

it("hides a task that belongs to another driver, and separates a failed read from a missing task", async () => {
  serve({ [TASKS]: { items: [task], total: 1 } });
  const first = render(await page({ tab: "contact", task: "task", driver_profile_id: "other" }));
  expect(screen.getByText("Contact task not found for these filters.")).toBeVisible();
  first.unmount();

  serve({ [TASKS]: offline() });
  render(await page({ tab: "contact", task: "task" }));
  const drawer = within(screen.getByRole("region", { name: "Drawer" }));
  expect(drawer.queryByText("Contact task not found for these filters.")).toBeNull();
  expect(drawer.getByRole("alert")).toBeVisible();
});

it("shows an unnamed selected task as unavailable", async () => {
  serve({ [TASKS]: { items: [{ ...task, driver_name: null }], total: 1 } });
  render(await page({ tab: "contact", task: "task" }));
  const drawer = within(screen.getByRole("region", { name: "Drawer" }));
  expect(drawer.getByRole("alert")).toBeVisible();
  expect(drawer.queryByRole("button", { name: /Record outcome/ })).toBeNull();
});
