import { describe, expect, it } from "vitest";
import {
  arriveKnown,
  arriveNew,
  backFallback,
  emptyTrail,
  markRefused,
  originOf,
  pageOf,
  pageTitle,
  parseTrail,
  staffAddress,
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

  it("leads back to the list after any number of reviews opened with the arrows", () => {
    const REVIEWS = "/admin/compliance?kind=trips";
    const tab = browser();
    tab.go(REVIEWS);
    tab.go("/admin/compliance/trips/t1");
    tab.go("/admin/compliance/trips/t2");
    tab.go("/admin/compliance/trips/t3");
    expect(tab.origin).toBe(REVIEWS);
    // The driver opened from a review is another page: Back returns to that review, then the list.
    tab.go(DRIVER);
    expect(tab.back()).toBe("/admin/compliance/trips/t3");
    expect(tab.back()).toBe(REVIEWS);
    // A review of another kind is not the next in this queue.
    tab.go("/admin/compliance/trips/t1");
    tab.go("/admin/compliance/drivers/d1");
    expect(tab.origin).toBe("/admin/compliance/trips/t1");
    // Opened from an address, the first review has no list behind it, and nor has the next.
    tab.load("/admin/compliance/cars/v1");
    tab.go("/admin/compliance/cars/v2");
    expect(tab.origin).toBeUndefined();
  });

  it("takes an Inbox item back to the list, or to the company it was opened from", () => {
    const LIST = "/admin/customer-service?type=complaints&status=waiting";
    const COMPANY = "/admin/companies/o1?tab=messages";
    const tab = browser();
    tab.go(COMPANY);
    tab.go("/admin/customer-service?open=m1");
    expect(tab.origin).toBe(COMPANY);
    // The next message, after this one is resolved.
    tab.go("/admin/customer-service?open=m2");
    expect(tab.origin).toBe(COMPANY);
    tab.go(LIST);
    tab.go(`${LIST}&open=m1`);
    tab.go(`${LIST}&open=m2`);
    expect(tab.origin).toBe(LIST);
    tab.go("/admin/customer-service?type=enquiries");
    tab.go("/admin/customer-service?type=enquiries&enquiry=e1");
    expect(tab.origin).toBe("/admin/customer-service?type=enquiries");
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

  it("gives the entry a Back link creates its own id, so each keeps its own scroll", () => {
    const tab = browser();
    tab.go(INVOICES);
    let trail = updateCurrent(tab.trail, { scroll: 900 });
    trail = arriveNew(trail, { how: "navigate" }, { id: "e2", address: MONEY, title: "C" }).trail;
    trail = startBack(trail, "e1");
    const back = arriveNew(trail, { how: "navigate" }, { id: "e3", address: INVOICES, title: "I" });
    expect(back.id).toBe("e3");
    expect(back.restore).toBe(900);
    // Scrolling the new visit elsewhere leaves the first visit's place as it was.
    const scrolled = updateCurrent(back.trail, { scroll: 40 });
    expect(scrolled.entries.map((entry) => [entry.id, entry.scroll])).toEqual([
      ["e1", 900],
      ["e2", 0],
      ["e3", 40],
    ]);
    expect(new Set(scrolled.entries.map((entry) => entry.id)).size).toBe(3);
  });

  it("recovers an entry whose id the router dropped only when its address is unique", () => {
    const tab = browser();
    tab.go(INVOICES);
    tab.go(MONEY);
    tab.go(DRIVER);
    const lost = { id: "lost", address: MONEY, title: "Campaign" };
    const one = arriveNew(tab.trail, { how: "traverse" }, lost);
    expect(one.id).toBe("e2");
    expect(originOf(one.trail)?.address).toBe(INVOICES);

    // The same campaign reached again from the driver: two entries share the address, so
    // nothing says which one this is. No guessed origin: the fixed fallback.
    tab.go(MONEY);
    const two = arriveNew(tab.trail, { how: "traverse" }, lost);
    expect(two.id).toBe("lost");
    expect(originOf(two.trail)).toBeUndefined();
  });

  it("never leads Back to a page that said This belongs to", () => {
    const tab = browser();
    tab.go(INVOICES);
    tab.go("/admin/administration");
    const refused = markRefused(tab.trail, "/admin/administration");
    // Global search from the refusal opens a campaign: Back is its fixed fallback.
    const next = arriveNew(refused, { how: "navigate" }, { id: "x", address: MONEY, title: "C" });
    expect(originOf(next.trail)).toBeUndefined();
    // A mark for another page changes nothing.
    expect(markRefused(tab.trail, "/admin/campaigns")).toEqual(tab.trail);
    // An origin stored before the mark is not offered either.
    const before = arriveNew(
      tab.trail,
      { how: "navigate" },
      { id: "y", address: MONEY, title: "C" },
    );
    const marked = {
      ...before.trail,
      entries: before.trail.entries.map((entry) =>
        entry.address === "/admin/administration" ? { ...entry, refused: true } : entry,
      ),
    };
    expect(originOf(before.trail)?.address).toBe("/admin/administration");
    expect(originOf(marked)).toBeUndefined();
  });

  it("keeps Back inside the staff portal, keeping the address exactly as the browser had it", () => {
    expect(staffAddress("/admin")).toBe("/admin");
    expect(staffAddress("/admin/finance/payments?q=Marula%20Kitchens&offset=25")).toBe(
      "/admin/finance/payments?q=Marula%20Kitchens&offset=25",
    );
    for (const address of [
      "/admin/../login",
      "/admin/%2e%2e/driver",
      "/admin/./../advertiser",
      "/administration",
      "//elsewhere.example/admin",
      "/\\elsewhere.example/admin",
      "/admin\\..\\login",
      "https://elsewhere.example/admin",
      "javascript:alert(1)",
      "admin/drivers",
    ])
      expect(staffAddress(address), address).toBeUndefined();
    const stored = {
      entries: [
        { id: "a", address: "/admin/../login", title: "Sign in", scroll: 0 },
        { id: "b", address: "/admin/drivers", title: "Drivers", scroll: 0, origin: "a" },
      ],
      current: "b",
    };
    const trail = parseTrail(JSON.stringify(stored));
    expect(trail.entries.map((entry) => entry.id)).toEqual(["b"]);
    expect(originOf(trail)).toBeUndefined();
    // Even an entry that reached the trail without parsing is never offered.
    expect(originOf(stored)).toBeUndefined();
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
    // Stored fields of the wrong kind are dropped, not trusted.
    expect(parseTrail(JSON.stringify({ entries: "none", current: 7, back: {} }))).toEqual({
      entries: [],
      current: undefined,
      back: undefined,
    });
  });

  it("starts no Back for an entry the trail does not hold", () => {
    const trail = parseTrail(
      JSON.stringify({
        entries: [{ id: "b", address: "/admin/drivers", title: "Drivers", scroll: 3 }],
        current: "b",
      }),
    );
    expect(startBack(trail, "gone")).toBe(trail);
    expect(startBack(trail, "b").back).toBe("b");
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
