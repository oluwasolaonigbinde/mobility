import { describe, expect, it } from "vitest";
import {
  WORK_SOURCES,
  WORKSPACES,
  canOpen,
  departmentPhrase,
  isDepartment,
  itemIsCurrent,
  sumSources,
  workspaceById,
  workspaceForPath,
  workspacesFor,
} from "./workspaces";

const ids = (list: { id: string }[]) => list.map((workspace) => workspace.id);

describe("workspace menus", () => {
  it("gives Super Admin all six destinations in menu order", () => {
    expect(ids(workspacesFor(["super_admin"]))).toEqual([
      "overview",
      "operations",
      "compliance",
      "finance",
      "customer_service",
      "administration",
    ]);
  });

  it("gives other staff only their own workspaces and nothing without a department", () => {
    expect(ids(workspacesFor(["finance"]))).toEqual(["finance"]);
    expect(ids(workspacesFor(["compliance", "finance"]))).toEqual(["compliance", "finance"]);
    expect(workspacesFor([])).toEqual([]);
    expect(canOpen(workspaceById("finance"), ["finance"])).toBe(true);
    expect(canOpen(workspaceById("overview"), ["finance"])).toBe(false);
  });

  it("owns every work source exactly once, and every source has a name and a list", () => {
    const owned = WORKSPACES.flatMap((workspace) => workspace.sources);
    expect(new Set(owned).size).toBe(owned.length);
    expect([...owned].sort()).toEqual(Object.keys(WORK_SOURCES).sort());
    for (const source of owned) {
      expect(WORK_SOURCES[source]!.label).toBeTruthy();
      expect(WORK_SOURCES[source]!.href).toMatch(/^\/admin\//);
    }
    expect(WORK_SOURCES.batches).toBeUndefined();
  });

  it("sends each money count to the tab or filter that lists exactly it", () => {
    expect(WORK_SOURCES.jobs_to_start!.href).toBe("/admin/cars?tab=start");
    expect(WORK_SOURCES.to_pay!.href).toBe("/admin/finance/payouts?tab=to-pay");
    // Failed payments are Problems' first view; other payment problems have their own.
    expect(WORK_SOURCES.failed_payments!.href).toBe("/admin/finance/payouts?tab=problems");
    expect(WORK_SOURCES.payment_alerts!.href).toBe(
      "/admin/finance/payouts?tab=problems&show=alerts",
    );
    expect(WORK_SOURCES.to_invoice!.href).toBe(
      "/admin/finance/payments?tab=invoices&show=to-issue",
    );
    expect(WORK_SOURCES.to_fund!.href).toBe("/admin/finance/payments?tab=received&show=to-fund");
    // The Companies page shows those needing an invite first; enquiries are an Inbox tab.
    expect(WORK_SOURCES.invites!.href).toBe("/admin/companies");
    expect(WORK_SOURCES.enquiries!.href).toBe("/admin/customer-service?tab=enquiries");
    expect(WORK_SOURCES.budget_paused!.href).toBe("/admin/finance?source=budget_paused");
  });

  it("gives Finance three menu items and Customer Service two", () => {
    const labels = (id: "finance" | "customer_service") =>
      workspaceById(id).items.map((item) => item.label);
    expect(labels("finance")).toEqual(["Dashboard", "Advertiser payments", "Driver payouts"]);
    expect(labels("customer_service")).toEqual(["Inbox", "Companies"]);
    const [inbox, companies] = workspaceById("customer_service").items;
    expect(inbox!.sources).toEqual(["complaints", "disputes", "contacts", "enquiries"]);
    expect(companies!.sources).toEqual(["invites"]);
    // The Dashboard has no count of its own: its sources are counted on the two lists.
    expect(workspaceById("finance").items[0]!.sources).toBeUndefined();
    const hrefs = new Set(WORKSPACES.flatMap((w) => w.items.map((item) => item.href)));
    for (const gone of ["/admin/money", "/admin/support", "/admin/enquiries", "/admin/advertisers"])
      expect(hrefs).not.toContain(gone);
  });
});

describe("current place", () => {
  it("matches an item by path and an exact item only by its own path", () => {
    const drivers = workspaceById("operations").items.find((item) => item.label === "Drivers")!;
    expect(itemIsCurrent(drivers, "/admin/drivers/123")).toBe(true);
    expect(itemIsCurrent(drivers, "/admin/drivers-old")).toBe(false);
    const overview = workspaceById("overview").items[0]!;
    expect(itemIsCurrent(overview, "/admin")).toBe(true);
    expect(itemIsCurrent(overview, "/admin/finance")).toBe(false);
    const dashboard = workspaceById("finance").items[0]!;
    expect(itemIsCurrent(dashboard, "/admin/finance")).toBe(true);
    expect(itemIsCurrent(dashboard, "/admin/finance/payouts")).toBe(false);
  });

  it("finds the workspace for a path and keeps the preferred one for shared pages", () => {
    const all = workspacesFor(["super_admin"]);
    expect(workspaceForPath("/admin")?.id).toBe("overview");
    expect(workspaceForPath("/admin/finance/payouts", all)?.id).toBe("finance");
    expect(workspaceForPath("/admin/companies/1", all)?.id).toBe("customer_service");
    expect(workspaceForPath("/admin/companies/1", all, "finance")?.id).toBe("finance");
    expect(workspaceForPath("/admin/administration/staff/x", all)?.id).toBe("administration");
    expect(workspaceForPath("/admin/campaigns/1", all)?.id).toBe("operations");
    expect(workspaceForPath("/admin/campaigns/1", all, "finance")?.id).toBe("finance");
    // A record page keeps the staffer in the workspace they came from.
    expect(workspaceForPath("/admin/campaigns/1", all, "customer_service")?.id).toBe(
      "customer_service",
    );
    expect(workspaceForPath("/admin/campaigns/1", all, "administration")?.id).toBe("operations");
    expect(workspaceForPath("/admin/nowhere", all)).toBeUndefined();
  });
});

describe("counts and refusals", () => {
  it("adds the counted sources and refuses to invent a zero from a bad count", () => {
    expect(sumSources({ quotes: 2, to_pay: 3 }, ["quotes", "to_pay", "corrections"])).toBe(5);
    expect(sumSources(undefined, ["quotes"])).toBeUndefined();
    expect(sumSources({ quotes: -1 }, ["quotes"])).toBeUndefined();
    expect(sumSources({ quotes: 1.5 }, ["quotes"])).toBeUndefined();
  });

  it("names the owning departments in plain words", () => {
    expect(departmentPhrase(["finance"])).toBe("Finance");
    expect(departmentPhrase(["operations", "compliance"])).toBe("Operations or Compliance");
    expect(departmentPhrase(["operations", "compliance", "finance"])).toBe(
      "Operations, Compliance or Finance",
    );
    expect(departmentPhrase(["super_admin", "finance"])).toBe("Finance");
    expect(departmentPhrase(["super_admin"])).toBe("Super Admin");
    expect(departmentPhrase([])).toBe("Super Admin");
  });

  it("recognises only known departments", () => {
    expect(isDepartment("finance")).toBe(true);
    expect(isDepartment("FINANCE")).toBe(false);
    expect(isDepartment(3)).toBe(false);
  });
});
