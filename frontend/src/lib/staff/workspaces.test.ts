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

  it("owns every work source exactly once, and every source has a name and a place", () => {
    const owned = WORKSPACES.flatMap((workspace) => workspace.sources);
    expect(new Set(owned).size).toBe(owned.length);
    expect([...owned].sort()).toEqual(Object.keys(WORK_SOURCES).sort());
    for (const workspace of WORKSPACES)
      for (const source of workspace.sources) {
        const found = WORK_SOURCES[source]!;
        expect(found.label).toBeTruthy();
        if (found.listed && source !== "jobs_to_start")
          expect(found.href).toBe(`${workspace.home}?source=${source}`);
      }
  });

  it("sends the Jobs to start count to its exact list on Cars", () => {
    expect(WORK_SOURCES.jobs_to_start!.href).toBe("/admin/cars?tab=start");
  });

  it("puts each of the seven existing page groups in at least one workspace menu", () => {
    const hrefs = new Set(WORKSPACES.flatMap((w) => w.items.map((item) => item.href)));
    for (const page of [
      "/admin/drivers",
      "/admin/campaigns",
      "/admin/compliance",
      "/admin/money",
      "/admin/support",
      "/admin/enquiries",
      "/admin/advertisers",
    ])
      expect(hrefs).toContain(page);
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
  });

  it("finds the workspace for a path and keeps the preferred one for shared pages", () => {
    const all = workspacesFor(["super_admin"]);
    expect(workspaceForPath("/admin")?.id).toBe("overview");
    expect(workspaceForPath("/admin/money", all)?.id).toBe("finance");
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
    expect(sumSources({ quotes: 2, batches: 3 }, ["quotes", "batches", "corrections"])).toBe(5);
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
