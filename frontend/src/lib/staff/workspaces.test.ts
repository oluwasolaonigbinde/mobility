import { describe, expect, it } from "vitest";
import {
  WORK_SOURCES,
  WORKSPACES,
  canOpen,
  departmentPhrase,
  departmentSources,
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
    expect(WORK_SOURCES.jobs_to_fit!.href).toBe("/admin/jobs?status=to_fit");
    expect(WORK_SOURCES.jobs_to_start!.href).toBe("/admin/jobs?status=to_start");
    expect(WORK_SOURCES.designs_to_print!.href).toBe("/admin/campaigns?status=design_to_print");
    expect(WORK_SOURCES.to_pay!.href).toBe("/admin/finance/payouts?tab=to-pay");
    // Problems lists failed payments, then other problems, on one page.
    expect(WORK_SOURCES.failed_payments!.href).toBe("/admin/finance/payouts?tab=problems");
    expect(WORK_SOURCES.payment_alerts!.href).toBe(
      "/admin/finance/payouts?tab=problems#other-problems",
    );
    expect(WORK_SOURCES.to_invoice!.href).toBe(
      "/admin/finance/payments?tab=invoices&show=to-issue",
    );
    // The three kinds of funding work open their own view of the Funding tab.
    expect(WORK_SOURCES.to_fund!.href).toBe("/admin/finance/payments?tab=funding&show=to-fund");
    expect(WORK_SOURCES.budget_paused!.href).toBe(
      "/admin/finance/payments?tab=funding&show=budget-paused",
    );
    expect(WORK_SOURCES.changes_funding!.href).toBe(
      "/admin/finance/payments?tab=funding&show=changes-funding",
    );
    // The invite count opens Companies filtered to exactly those rows.
    expect(WORK_SOURCES.invites!.href).toBe("/admin/companies?login=needs_invite");
    expect(WORK_SOURCES.enquiries!.href).toBe("/admin/customer-service?type=enquiries");
    expect(WORK_SOURCES.complaints!.href).toBe("/admin/customer-service?type=complaints");
    expect(WORK_SOURCES.disputes!.href).toBe("/admin/customer-service?type=disputes");
    expect(WORK_SOURCES.contacts!.href).toBe("/admin/customer-service?type=contact");
    // A tracking alert opens Tracking, the page that lists it.
    expect(WORK_SOURCES.tracking_alerts!.href).toBe("/admin/tracking");
  });

  it("names each source in the words its list uses", () => {
    expect(WORK_SOURCES.campaigns!.label).toBe("Campaigns to approve");
    expect(WORK_SOURCES.jobs_to_start!.label).toBe("Jobs ready to start");
    expect(WORK_SOURCES.designs_to_print!.label).toBe("New designs to print");
    expect(WORK_SOURCES.complaints!.label).toBe("Messages");
  });

  it("puts each kind on exactly one menu item, so a department's number is its items' sum", () => {
    for (const workspace of WORKSPACES) {
      const onItems = departmentSources(workspace);
      expect(new Set(onItems).size).toBe(onItems.length);
      expect([...onItems].sort()).toEqual([...workspace.sources].sort());
    }
    const payments = workspaceById("finance").items.find(
      (item) => item.label === "Advertiser payments",
    )!;
    expect(payments.sources).toEqual([
      "quotes",
      "to_invoice",
      "to_fund",
      "budget_paused",
      "changes_funding",
      "designs_not_printed",
      "refunds_due",
    ]);
  });

  it("gives Operations its six pages and Compliance its three", () => {
    const operations = workspaceById("operations").items;
    expect(operations.map((item) => [item.label, item.href])).toEqual([
      ["Dashboard", "/admin/operations"],
      ["Campaigns", "/admin/campaigns"],
      ["Drivers", "/admin/drivers"],
      ["Cars", "/admin/cars"],
      ["Jobs", "/admin/jobs"],
      ["Tracking", "/admin/tracking"],
    ]);
    // Open tracking alerts count on Tracking, the page that lists them, not on the Dashboard too.
    expect(operations.at(-1)!.sources).toEqual(["tracking_alerts"]);
    expect(operations[0]!.sources).not.toContain("tracking_alerts");
    expect(departmentSources(workspaceById("operations")).sort()).toEqual(
      [...workspaceById("operations").sources].sort(),
    );
    expect(workspaceById("compliance").items.map((item) => [item.label, item.href])).toEqual([
      ["Reviews", "/admin/compliance"],
      ["Drivers", "/admin/drivers"],
      ["Cars", "/admin/cars?status=expired"],
    ]);
    // A driver or car page opened from Compliance keeps Compliance's menu.
    const all = workspacesFor(["super_admin"]);
    expect(workspaceForPath("/admin/cars", all, "compliance")?.id).toBe("compliance");
    expect(workspaceForPath("/admin/drivers/d1", all, "compliance")?.id).toBe("compliance");
    expect(workspaceForPath("/admin/cars", all)?.id).toBe("operations");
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
