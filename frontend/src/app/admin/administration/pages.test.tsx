import { render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "@/lib/api/errors";
const mocks = vi.hoisted(() => ({
  get: vi.fn(),
  caps: ["staff.manage", "audit.read_all", "system.tools"],
  departments: ["super_admin"],
  pathname: "/admin/administration",
  notFound: vi.fn(() => {
    throw new Error("NOT_FOUND");
  }),
}));
vi.mock("@/lib/api/client", () => ({ createApiClient: () => ({ GET: mocks.get }) }));
vi.mock("@/lib/auth/session", () => ({ getSessionToken: async () => "token" }));
vi.mock("@/lib/auth/current-user", () => ({
  requireRole: async () => ({
    user: { id: "00000000-0000-4000-8000-000000000001", role: "admin", full_name: "Efe Okoro" },
    staff: { departments: mocks.departments, capabilities: mocks.caps },
  }),
}));
vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/navigation")>()),
  notFound: mocks.notFound,
  usePathname: () => mocks.pathname,
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
}));
vi.mock("../users/user-status-menu", () => ({
  UserStatusMenu: ({ status }: { status: string }) => (
    <button>{status === "active" ? "Suspend" : "Reactivate"}</button>
  ),
}));
vi.mock("./staff/[userId]/departments-form", () => ({
  DepartmentsForm: ({ current }: { current: string[] }) => (
    <p>Departments form: {current.join(",")}</p>
  ),
}));
vi.mock("../users/new/create-user-form", () => ({
  CreateUserForm: () => <p>Create staff form</p>,
}));
vi.mock("../alert-actions", () => ({ followUpAlertAction: vi.fn() }));

import AdministrationLayout from "./layout";
import AdministrationTabsLayout from "./(tabs)/layout";
import StaffPage from "./(tabs)/page";
import ActivityPage from "./(tabs)/activity/page";
import SystemPage from "./(tabs)/system/page";
import AddStaffPage from "./staff/new/page";
import StaffMemberPage from "./staff/[userId]/page";
import { pinToday } from "@/test/pin-today";

pinToday();

const props = <T extends Record<string, string>>(query: T) => ({
  searchParams: Promise.resolve(query),
});
const member = (overrides: Record<string, unknown> = {}) => ({
  id: "00000000-0000-4000-8000-000000000002",
  full_name: "Hauwa Sani",
  email: "hauwa@terrax.example",
  phone: null,
  role: "admin",
  status: "active",
  staff_departments: ["finance"],
  can_change_departments: true,
  can_change_status: true,
  ...overrides,
});
const memberPage = () =>
  StaffMemberPage({ params: Promise.resolve({ userId: "00000000-0000-4000-8000-000000000002" }) });
const respond = (data: unknown) =>
  mocks.get.mockImplementation(async (path: string) =>
    path.endsWith("/audit-events") ? { data: { items: [], total: 0 } } : { data },
  );
const queryOf = (path: string) =>
  mocks.get.mock.calls.find(([called]) => called === path)?.[1]?.params?.query;

beforeEach(() => {
  vi.clearAllMocks();
  mocks.caps = ["staff.manage", "audit.read_all", "system.tools"];
  mocks.departments = ["super_admin"];
  mocks.pathname = "/admin/administration";
  mocks.get.mockResolvedValue({ data: { items: [], total: 0 } });
});

describe("Administration layout", () => {
  it("adds no title of its own to a page that has one", async () => {
    render(await AdministrationLayout({ children: <p>One person</p> }));
    expect(screen.getByText("One person")).toBeVisible();
    expect(screen.queryByRole("heading")).toBeNull();
    expect(screen.queryByRole("navigation")).toBeNull();
  });

  it("shows one heading and the three tabs to a Super Admin", async () => {
    render(await AdministrationTabsLayout({ children: <p>Tab body</p> }));
    expect(screen.getByRole("heading", { level: 1, name: "Administration" })).toBeVisible();
    const tabs = screen.getByRole("navigation", { name: "Administration" });
    expect(
      within(tabs)
        .getAllByRole("link")
        .map((tab) => tab.textContent),
    ).toEqual(["Staff", "Activity", "System"]);
    expect(within(tabs).getByRole("link", { name: "Staff" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    expect(screen.getByText("Tab body")).toBeVisible();
    // The Staff tab's own button stands beside the title.
    expect(screen.getByRole("link", { name: "Add staff" })).toHaveAttribute(
      "href",
      "/admin/administration/staff/new",
    );
  });

  it("shows the open system alerts on the System tab, the menu's Administration number", async () => {
    mocks.get.mockImplementation(async (path: string) =>
      path === "/api/v1/admin/badge-summary"
        ? { data: { source_counts: { system_alerts: 3 } } }
        : { data: { items: [], total: 0 } },
    );
    render(await AdministrationTabsLayout({ children: null }));
    const tabs = screen.getByRole("navigation", { name: "Administration" });
    expect(within(tabs).getByRole("link", { name: /System/ })).toHaveTextContent("3");
    expect(within(tabs).getByRole("link", { name: "Staff" })).not.toHaveTextContent("3");
  });

  it("marks the open tab, where nobody is added", async () => {
    mocks.pathname = "/admin/administration/activity";
    render(await AdministrationTabsLayout({ children: null }));
    expect(screen.getByRole("link", { name: "Activity" })).toHaveAttribute("aria-current", "page");
    expect(screen.queryByRole("link", { name: "Add staff" })).toBeNull();
  });

  it("tells other staff it belongs to Super Admin and reads nothing", async () => {
    mocks.caps = [];
    mocks.departments = ["finance"];
    render(await AdministrationLayout({ children: <p>Tab body</p> }));
    expect(screen.getByRole("heading", { name: "This belongs to Super Admin" })).toBeVisible();
    expect(screen.getByRole("link", { name: /Go to Finance/ })).toHaveAttribute(
      "href",
      "/admin/finance",
    );
    expect(screen.queryByText("Tab body")).toBeNull();
    expect(await StaffPage(props({}))).toBeNull();
    expect(await ActivityPage(props({}))).toBeNull();
    expect(await SystemPage(props({}))).toBeNull();
    expect(await AddStaffPage()).toBeNull();
    expect(await memberPage()).toBeNull();
    expect(mocks.get).not.toHaveBeenCalled();
  });
});

describe("Staff list", () => {
  it("searches staff by name and department and links each login", async () => {
    mocks.get.mockResolvedValue({
      data: {
        items: [member(), member({ id: "x", full_name: "Bola", staff_departments: [] })],
        total: 30,
      },
    });
    render(await StaffPage(props({ q: " Hauwa ", department: "finance", offset: "25.7" })));
    expect(queryOf("/api/v1/admin/users")).toEqual({
      role: "admin",
      q: "Hauwa",
      department: "finance",
      status: undefined,
      limit: 25,
      offset: 25,
    });
    const table = screen.getByRole("table", { name: "Staff logins" });
    expect(within(table).getByRole("link", { name: "Hauwa Sani" })).toHaveAttribute(
      "href",
      "/admin/administration/staff/00000000-0000-4000-8000-000000000002",
    );
    expect(within(table).getByText("Finance")).toBeVisible();
    expect(within(table).getByText("No department")).toBeVisible();
    expect(screen.getByRole("link", { name: /Prev/ })).toHaveAttribute(
      "href",
      "/admin/administration?q=Hauwa&department=finance",
    );
    expect(screen.getByRole("link", { name: "Clear" })).toBeVisible();
  });

  it("filters staff by status, keeping it in paging", async () => {
    mocks.get.mockResolvedValue({ data: { items: [member()], total: 30 } });
    render(await StaffPage(props({ status: "suspended" })));
    expect(queryOf("/api/v1/admin/users")).toMatchObject({ role: "admin", status: "suspended" });
    expect(
      within(screen.getByRole("combobox", { name: "Status" }))
        .getAllByRole("option")
        .map((option) => [option.getAttribute("value"), option.textContent]),
    ).toEqual([
      ["", "All"],
      ["active", "Active"],
      ["invited", "Invited"],
      ["suspended", "Suspended"],
      ["disabled", "Turned off"],
    ]);
    expect(screen.getByRole("combobox", { name: "Status" })).toHaveValue("suspended");
    expect(screen.getByRole("link", { name: /Next/ })).toHaveAttribute(
      "href",
      "/admin/administration?status=suspended&offset=25",
    );
    expect(screen.getByRole("link", { name: "Clear" })).toBeVisible();
  });

  it("ignores an unknown status", async () => {
    mocks.get.mockResolvedValue({ data: { items: [], total: 0 } });
    render(await StaffPage(props({ status: "boss" })));
    expect(queryOf("/api/v1/admin/users")).toMatchObject({ status: undefined });
  });

  it("ignores an unknown department and shows a failed read as unavailable", async () => {
    mocks.get.mockRejectedValue(new Error("offline"));
    render(await StaffPage(props({ department: "boss" })));
    expect(queryOf("/api/v1/admin/users")).toMatchObject({ department: undefined, offset: 0 });
    expect(screen.getByRole("alert")).toHaveTextContent("Couldn't load staff.");
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("says plainly when nothing matches", async () => {
    render(await StaffPage(props({ q: "nobody" })));
    expect(screen.getByText('No match for "nobody".')).toBeVisible();
    render(await StaffPage(props({ status: "invited" })));
    expect(screen.getByText("No staff match.")).toBeVisible();
    render(await StaffPage(props({})));
    expect(screen.getByText("No staff logins yet.")).toBeVisible();
  });
});

describe("Staff member", () => {
  it("shows departments, login, status control and recent activity", async () => {
    mocks.get.mockImplementation(async (path: string) =>
      path.endsWith("/audit-events")
        ? {
            data: {
              items: [
                { id: "e1", action: "auth.login.succeeded", created_at: "2026-12-01T09:00:00Z" },
                {
                  id: "e2",
                  action: "provider.payout_line.reconciled",
                  created_at: "2026-12-01T08:00:00Z",
                },
                {
                  id: "e3",
                  action: "admin.payout_line.reconciled",
                  created_at: "2026-12-01T07:00:00Z",
                },
              ],
              total: 3,
            },
          }
        : { data: member() },
    );
    render(await memberPage());
    expect(screen.getByRole("heading", { level: 1, name: "Hauwa Sani" })).toBeVisible();
    expect(screen.getByText("Departments form: finance")).toBeVisible();
    expect(screen.getByText("Not given")).toBeVisible();
    expect(screen.getByRole("button", { name: "Suspend" })).toBeVisible();
    // The login, with its buttons, comes before the activity.
    expect(screen.getAllByRole("heading", { level: 2 }).map((title) => title.textContent)).toEqual([
      "Departments",
      "Login",
      "Recent activity",
    ]);
    const recent = screen.getByRole("list", { name: "Recent activity" });
    // Everything recorded under this login, as it is.
    expect(within(recent).getAllByRole("listitem")).toHaveLength(3);
    expect(recent).toHaveTextContent("Signed in");
    expect(recent).toHaveTextContent("Tue 1 Dec, 10:00");
    // All three are here, so there is no more to see.
    expect(screen.queryByRole("link", { name: "See all" })).toBeNull();
    // Back to where the person came from; with no trail, the Staff list.
    expect(screen.getByRole("navigation", { name: "Back" })).toHaveTextContent(/^Staff$/);
    expect(screen.getByRole("link", { name: "hauwa@terrax.example" })).toHaveAttribute(
      "href",
      "mailto:hauwa@terrax.example",
    );
    expect(queryOf("/api/v1/admin/audit-events")).toEqual({
      actor_user_id: "00000000-0000-4000-8000-000000000002",
      limit: 5,
    });
  });

  it("leads from the latest five to everything the person did", async () => {
    mocks.get.mockImplementation(async (path: string) =>
      path.endsWith("/audit-events")
        ? {
            data: {
              items: Array.from({ length: 5 }, (_, index) => ({
                id: `e${index}`,
                action: "auth.login.succeeded",
                created_at: "2026-12-01T09:00:00Z",
              })),
              total: 6,
            },
          }
        : { data: member() },
    );
    render(await memberPage());
    expect(screen.getByRole("link", { name: "See all" })).toHaveAttribute(
      "href",
      "/admin/administration/activity?person=00000000-0000-4000-8000-000000000002",
    );
  });

  it("offers no controls on your own login or the last Super Admin", async () => {
    respond(
      member({
        id: "00000000-0000-4000-8000-000000000001",
        staff_departments: ["super_admin"],
        can_change_departments: false,
        can_change_status: false,
      }),
    );
    render(await memberPage());
    expect(screen.getByText("You can't change your own departments.")).toBeVisible();
    expect(screen.queryByText(/Departments form/)).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();

    respond(
      member({
        staff_departments: ["super_admin"],
        can_change_departments: false,
        can_change_status: false,
      }),
    );
    render(await memberPage());
    expect(
      screen.getByText("Another Super Admin must exist before this one can change."),
    ).toBeVisible();
  });

  it("skips recent activity without access to the full log", async () => {
    mocks.caps = ["staff.manage"];
    mocks.get.mockResolvedValue({ data: member() });
    render(await memberPage());
    expect(screen.queryByRole("heading", { name: "Recent activity" })).toBeNull();
    expect(mocks.get).toHaveBeenCalledTimes(1);
  });

  it("treats a bad id, a missing login and a non-staff login as not found", async () => {
    await expect(StaffMemberPage({ params: Promise.resolve({ userId: "nope" }) })).rejects.toThrow(
      "NOT_FOUND",
    );
    mocks.get.mockRejectedValueOnce(new ApiError(404, { code: "NOT_FOUND", message: "x" }));
    await expect(memberPage()).rejects.toThrow("NOT_FOUND");
    mocks.get.mockResolvedValue({ data: member({ role: "driver" }) });
    await expect(memberPage()).rejects.toThrow("NOT_FOUND");
  });

  it("shows an unavailable read with a way to try again", async () => {
    mocks.get.mockRejectedValue(new Error("offline"));
    render(await memberPage());
    expect(screen.getAllByRole("alert")[0]).toHaveTextContent("Couldn't load this staff member.");
    // The page still says what it is and leads Back.
    expect(screen.getByRole("heading", { level: 1, name: "Staff member" })).toBeVisible();
    expect(screen.getByRole("navigation", { name: "Back" })).toHaveTextContent(/^Staff$/);
  });
});

it("adds staff with the staff form under Administration", async () => {
  render(await AddStaffPage());
  expect(screen.getByRole("heading", { level: 1, name: "Add staff" })).toBeVisible();
  expect(screen.getByRole("navigation", { name: "Back" })).toHaveTextContent(/^Staff$/);
  expect(screen.getByText("Create staff form")).toBeVisible();
});

describe("Activity", () => {
  it("sends every filter to the log and turns Nigeria days into UTC bounds", async () => {
    mocks.get.mockImplementation(async (path: string) =>
      path.endsWith("/users")
        ? { data: { items: [member()], total: 1 } }
        : {
            data: {
              items: [
                {
                  id: "e1",
                  action: "admin.campaign.paused",
                  actor_email: "hauwa@terrax.example",
                  actor_name: "Hauwa Sani",
                  actor_departments: ["operations"],
                  created_at: "2026-12-01T09:00:00Z",
                },
                {
                  id: "e2",
                  action: "auth.login.failed",
                  actor_email: null,
                  actor_departments: [],
                  created_at: "2026-12-01T08:00:00Z",
                },
              ],
              total: 2,
            },
          },
    );
    render(
      await ActivityPage(
        props({
          department: "operations",
          person: "00000000-0000-4000-8000-000000000002",
          action: "admin.campaign.paused",
          from: "2026-12-01",
          to: "2026-12-02",
        }),
      ),
    );
    expect(queryOf("/api/v1/admin/audit-events")).toEqual({
      limit: 50,
      offset: 0,
      department: "operations",
      actor_user_id: "00000000-0000-4000-8000-000000000002",
      action: "admin.campaign.paused",
      created_from: "2026-11-30T23:00:00.000Z",
      created_to: "2026-12-02T22:59:59.999Z",
    });
    const table = screen.getByRole("table", { name: "Activity" });
    expect(within(table).getByText("Campaign paused")).toBeVisible();
    expect(within(table).getByText("Hauwa Sani")).toBeVisible();
    expect(within(table).getByText("Operations")).toBeVisible();
    expect(within(table).getByText("—")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Show" })).toBeNull();
    expect(screen.getByLabelText("Person")).toHaveValue("00000000-0000-4000-8000-000000000002");
    expect(within(table).getByText("Tue 1 Dec, 10:00")).toBeVisible();
    // A link with filters set opens them on a phone, so a short list explains itself.
    expect(screen.getByRole("button", { name: "Filters" })).toHaveAttribute(
      "aria-expanded",
      "true",
    );
    expect(screen.getByLabelText("What")).toHaveValue("admin.campaign.paused");
  });

  it("names a person who is not among the newest hundred", async () => {
    mocks.get.mockImplementation(async (path: string) =>
      path.endsWith("/users")
        ? { data: { items: [], total: 101 } }
        : {
            data: {
              items: [
                {
                  id: "e1",
                  action: "auth.login.succeeded",
                  actor_email: "hauwa@terrax.example",
                  actor_name: "Hauwa Sani",
                  actor_departments: [],
                  created_at: "2026-12-01T09:00:00Z",
                },
              ],
              total: 1,
            },
          },
    );
    render(await ActivityPage(props({ person: "00000000-0000-4000-8000-000000000002" })));
    expect(screen.getByLabelText("Person")).toHaveDisplayValue("Hauwa Sani");
  });

  it("drops filters that are not real values", async () => {
    render(
      await ActivityPage(
        props({ department: "x", person: "abc", action: "delete.all", from: "2026-13-01" }),
      ),
    );
    expect(queryOf("/api/v1/admin/audit-events")).toEqual({
      limit: 50,
      offset: 0,
      department: undefined,
      actor_user_id: undefined,
      action: undefined,
      created_from: undefined,
      created_to: undefined,
    });
    expect(screen.getByText("No activity yet.")).toBeVisible();
    expect(screen.queryByRole("link", { name: "Clear" })).toBeNull();
  });

  it("shows a failed log read as unavailable", async () => {
    mocks.get.mockRejectedValue(new Error("offline"));
    render(await ActivityPage(props({ department: "finance" })));
    expect(screen.getByRole("alert")).toBeVisible();
    expect(screen.queryByRole("table")).toBeNull();
  });
});

describe("System", () => {
  it("lists open system health alerts with a follow-up form", async () => {
    mocks.get.mockImplementation(async (path: string) =>
      path.endsWith("/alerts")
        ? {
            data: {
              items: [
                {
                  id: "alert-1",
                  kind: "business_health",
                  detail: { check: "email_unavailable" },
                  created_at: new Date(Date.now() - 3 * 3_600_000).toISOString(),
                },
              ],
              total: 1,
            },
          }
        : { data: { items: [], total: 0 } },
    );
    render(await SystemPage(props({})));
    expect(queryOf("/api/v1/admin/payouts/automatic/alerts")).toEqual({
      alert_status: "open",
      department: "super_admin",
      limit: 50,
      offset: 0,
    });
    expect(screen.getByText("Emails aren't connected yet")).toBeVisible();
    expect(screen.queryByText("3 hours")).toBeNull();
    // The menu, the tab and the alerts already say what these are.
    expect(screen.queryByText("System check needs attention")).toBeNull();
    expect(screen.queryByRole("heading", { name: "System health alerts" })).toBeNull();
    expect(screen.getByRole("button", { name: "Mark followed up" })).toBeVisible();
    expect(mocks.get).toHaveBeenCalledTimes(1);
  });

  it("pages the alerts on their own, keeping the trips' place (REQ-359 T)", async () => {
    mocks.get.mockImplementation(async (path: string) =>
      path.endsWith("/alerts")
        ? {
            data: {
              items: Array.from({ length: 50 }, (_, index) => ({
                id: `alert-${index}`,
                kind: "business_health",
                detail: { check: "email_unavailable" },
                created_at: new Date().toISOString(),
              })),
              total: 120,
            },
          }
        : { data: { items: [], total: 0 } },
    );
    render(await SystemPage(props({ alerts_offset: "50" })));
    expect(queryOf("/api/v1/admin/payouts/automatic/alerts")).toMatchObject({
      limit: 50,
      offset: 50,
    });
    const health = screen.getByRole("region", { name: "System health alerts" });
    const pager = within(within(health).getByRole("navigation", { name: "Pagination" }));
    expect(pager.getByText("Page 2 of 3")).toBeVisible();
    const next = pager.getByRole("link", { name: /Next/ }).getAttribute("href")!;
    expect(next).toContain("alerts_offset=100");
  });

  it("says when there are no alerts and when they cannot be read", async () => {
    render(await SystemPage(props({})));
    expect(screen.getByText("No alerts.")).toBeVisible();
    mocks.get.mockRejectedValue(new Error("offline"));
    render(await SystemPage(props({})));
    expect(screen.getByRole("alert")).toBeVisible();
  });

  it("holds only the system health alerts: trips are recalculated from the driver's Trips tab", async () => {
    render(await SystemPage(props({})));
    expect(screen.queryByText(/Recalculate/)).toBeNull();
    expect(mocks.get.mock.calls.map(([path]) => path)).toEqual([
      "/api/v1/admin/payouts/automatic/alerts",
    ]);
  });
});
