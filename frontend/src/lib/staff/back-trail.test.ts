import { describe, expect, it } from "vitest";
import {
  arriveKnown,
  arriveNew,
  backFallback,
  emptyTrail,
  originOf,
  pageOf,
  pageTitle,
  parseTrail,
  startBack,
  TRAIL_LIMIT,
  updateCurrent,
  type Arrival,
  type BackRecord,
  type Trail,
} from "./back-trail";
import { workspaceForPath, workspacesFor, type Department } from "./workspaces";

const INVOICES = "/admin/finance/payments?tab=invoices&status=owing&offset=25";
const MONEY = "/admin/campaigns/c1?tab=money";
const CARS = "/admin/campaigns/c1?tab=cars";
const DRIVER = "/admin/drivers/d1?tab=jobs";
const CAMPAIGN = "/admin/campaigns/c1";

/** A small browser: each history entry carries the id the rules gave it. */
function browser(start: Trail = emptyTrail()) {
  let trail = start;
  let ids = 0;
  const history: { id: string; address: string }[] = [];
  let at = -1;
  const visit = (address: string, arrival: Arrival, title = address) => {
    const result = arriveNew(trail, arrival, { id: `e${(ids += 1)}`, address, title });
    trail = result.trail;
    return result.id;
  };
  return {
    get trail() {
      return trail;
    },
    /** A link or router push. */
    go(address: string, title?: string) {
      history.splice(at + 1);
      history.push({ id: visit(address, { how: "navigate" }, title), address });
      at = history.length - 1;
    },
    /** A fresh document load (pasted address, new tab, plain GET form). */
    load(address: string, referrer?: string) {
      history.splice(at + 1);
      history.push({ id: visit(address, { how: "load", referrer }), address });
      at = history.length - 1;
    },
    /** Browser Back (-1) or Forward (+1): the entry keeps its id. */
    traverse(step: number) {
      at += step;
      const entry = history[at]!;
      trail = arriveKnown(trail, entry.id, entry.address, entry.address);
    },
    reload() {
      const entry = history[at]!;
      trail = arriveKnown(trail, entry.id, entry.address, entry.address);
    },
    /** The Back link: what it shows, then the click. */
    back() {
      const origin = originOf(trail);
      if (!origin) return undefined;
      trail = startBack(trail, origin.id);
      this.go(origin.address);
      return origin.address;
    },
    get origin() {
      return originOf(trail)?.address;
    },
    get here() {
      return history[at]?.address;
    },
  };
}

describe("the Back trail", () => {
  it("walks Invoices page 2 → campaign Money → Cars → driver Jobs → campaign back home", () => {
    const tab = browser();
    tab.go(INVOICES);
    tab.go(MONEY);
    tab.go(CARS); // a tab change: the same page keeps its origin
    tab.go(DRIVER);
    tab.go(CAMPAIGN);
    expect(tab.back()).toBe(DRIVER);
    expect(tab.back()).toBe(CARS);
    expect(tab.back()).toBe(INVOICES);
    expect(tab.origin).toBeUndefined(); // Invoices was the start: the fallback from here
  });

  it("keeps the origin through a filter change and through browser Back and Forward", () => {
    const tab = browser();
    tab.go("/admin/finance/payments?tab=invoices");
    tab.go(INVOICES); // a GET filter change on the same page
    tab.go(MONEY);
    expect(tab.origin).toBe(INVOICES);
    tab.traverse(-1);
    expect(tab.here).toBe(INVOICES);
    tab.traverse(+1);
    expect(tab.here).toBe(MONEY);
    expect(tab.origin).toBe(INVOICES);
  });

  it("does not bounce after a Back link: browser Back and Forward then keep their places", () => {
    const tab = browser();
    tab.go(INVOICES);
    tab.go(MONEY);
    tab.go(DRIVER);
    expect(tab.back()).toBe(MONEY);
    expect(tab.origin).toBe(INVOICES); // not the driver it came back from
    tab.traverse(-1); // browser Back: the driver entry, which still has its own origin
    expect(tab.here).toBe(DRIVER);
    expect(tab.origin).toBe(MONEY);
    tab.traverse(+1);
    expect(tab.origin).toBe(INVOICES);
  });

  it("keeps the trail on reload", () => {
    const tab = browser();
    tab.go(INVOICES);
    tab.go(MONEY);
    tab.reload();
    expect(tab.origin).toBe(INVOICES);
  });

  it("gives a pasted address or a new tab no origin, and a link from this tab one", () => {
    const tab = browser();
    tab.go(INVOICES);
    tab.load(CAMPAIGN); // pasted: no referrer
    expect(tab.origin).toBeUndefined();
    tab.load(DRIVER, "/admin/somewhere-else");
    expect(tab.origin).toBeUndefined();
    tab.load(MONEY, DRIVER); // a full load reached from the page the tab was on
    expect(tab.origin).toBe(DRIVER);
    tab.load(CARS); // same page as the stored current entry (a plain GET form)
    expect(tab.origin).toBe(DRIVER);
  });

  it("starts empty for a new sign-in (another key) and ignores unknown ids", () => {
    const tab = browser();
    tab.go(INVOICES);
    tab.go(MONEY);
    // The new sign-in reads its own key: nothing stored.
    const fresh = arriveKnown(emptyTrail(), "e2", MONEY, "Campaign");
    expect(originOf(fresh)).toBeUndefined();
  });

  it("takes the latest entry with the same address when the router dropped an entry's id", () => {
    const tab = browser();
    tab.go(INVOICES);
    tab.go(MONEY);
    tab.go(DRIVER);
    const { trail, id } = arriveNew(
      tab.trail,
      { how: "traverse" },
      {
        id: "lost",
        address: MONEY,
        title: "Campaign",
      },
    );
    expect(id).toBe("e2");
    expect(originOf(trail)?.address).toBe(INVOICES);
  });

  it("saves scroll and title on the current entry only, and keeps at most 50 entries", () => {
    const tab = browser();
    tab.go(INVOICES);
    tab.go(MONEY);
    const saved = updateCurrent(tab.trail, { scroll: 640, title: "Lagos launch" });
    expect(saved.entries.map((entry) => entry.scroll)).toEqual([0, 640]);
    expect(saved.entries[1]!.title).toBe("Lagos launch");
    for (let index = 0; index < TRAIL_LIMIT + 10; index += 1) tab.go(`/admin/drivers/d${index}`);
    expect(tab.trail.entries).toHaveLength(TRAIL_LIMIT);
  });

  it("reads anything malformed as an empty trail", () => {
    expect(parseTrail(null)).toEqual(emptyTrail());
    expect(parseTrail("{not json")).toEqual(emptyTrail());
    expect(
      parseTrail(
        JSON.stringify({
          entries: [
            { id: "a", address: "https://elsewhere.example/x", title: "x", scroll: 0 },
            { id: "b", address: "/admin/drivers", title: "Drivers", scroll: 3 },
          ],
          current: "b",
        }),
      ).entries.map((entry) => entry.id),
    ).toEqual(["b"]);
  });

  it("names pages without the product name and tells pages apart by path", () => {
    expect(pageTitle("Advertiser payments · Cardvert")).toBe("Advertiser payments");
    expect(pageOf(MONEY)).toBe("/admin/campaigns/c1");
  });
});

describe("Back's fixed fallback", () => {
  const RECORDS: BackRecord[] = [
    "campaign",
    "driver",
    "company",
    "staff",
    "drivers_review",
    "cars_review",
    "artwork_review",
    "installations_review",
    "trips_review",
  ];
  const LOGINS: Department[][] = [
    ["super_admin"],
    ["operations"],
    ["compliance"],
    ["finance"],
    ["customer_service"],
    ["finance", "customer_service"],
  ];

  it.each(LOGINS)("never leads %s to a page that belongs to someone else", (...departments) => {
    const offered = workspacesFor(departments);
    for (const record of RECORDS) {
      const target = backFallback(record, departments)!;
      expect(target, record).toBeDefined();
      // Every staff list page is guarded by the workspace that lists it.
      expect(
        workspaceForPath(pageOf(target.href), offered),
        `${record}: ${target.href}`,
      ).toBeDefined();
    }
  });

  it("is the record's own list when the department holds it, otherwise its home", () => {
    expect(backFallback("campaign", ["operations"])).toEqual({
      label: "Campaigns",
      href: "/admin/campaigns",
    });
    expect(backFallback("campaign", ["finance"])).toEqual({
      label: "Dashboard",
      href: "/admin/finance",
    });
    expect(backFallback("company", ["finance"])).toEqual({
      label: "Dashboard",
      href: "/admin/finance",
    });
    expect(backFallback("company", ["customer_service"])?.href).toBe("/admin/companies");
    expect(backFallback("trips_review", ["customer_service"])).toEqual({
      label: "Inbox",
      href: "/admin/customer-service",
    });
    expect(backFallback("trips_review", ["compliance"])?.href).toBe("/admin/compliance?kind=trips");
    expect(backFallback("staff", ["super_admin"])).toEqual({
      label: "Staff",
      href: "/admin/administration",
    });
    expect(backFallback("driver", [])).toBeUndefined();
  });
});
