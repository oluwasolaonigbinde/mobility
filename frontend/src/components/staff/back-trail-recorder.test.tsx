import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { TRAIL_PREFIX } from "@/lib/staff/back-trail";

const nav = vi.hoisted(() => ({ push: vi.fn(), pathname: "/admin/campaigns/c1", search: "" }));
vi.mock("next/navigation", () => ({
  usePathname: () => nav.pathname,
  useSearchParams: () => new URLSearchParams(nav.search),
  useRouter: () => ({ push: nav.push }),
}));

import { BackLink } from "./back-link";
import { BackTrail } from "./back-trail-recorder";

const KEY = `${TRAIL_PREFIX}u1:abc`;
const FALLBACK = { label: "Campaigns", href: "/admin/campaigns" };
const INVOICES = "/admin/finance/payments?tab=invoices&status=owing&offset=25";

const page = (
  <BackTrail storageKey={KEY}>
    <BackLink fallback={FALLBACK} />
    <a href="#rows">Emeka Nwankwo</a>
    <button type="button">Not a link</button>
  </BackTrail>
);

const stored = () => JSON.parse(sessionStorage.getItem(KEY) ?? "null");
const current = () => {
  const trail = stored();
  return trail.entries.find((entry: { id: string }) => entry.id === trail.current);
};

/** The frames the page asked for, run by hand so the test decides when the page has grown. */
let frames: FrameRequestCallback[] = [];
const frame = () => act(() => frames.shift()?.(0));
const setScrollY = (value: number) =>
  Object.defineProperty(window, "scrollY", { value, configurable: true });
const setPageHeight = (value: number) =>
  Object.defineProperty(document.documentElement, "scrollHeight", { value, configurable: true });
const setReferrer = (value: string) =>
  Object.defineProperty(document, "referrer", { value, configurable: true });

/** The tab was on Invoices page 2 (scrolled to 900), opened a campaign and pressed Back. */
function backToInvoices() {
  sessionStorage.setItem(
    KEY,
    JSON.stringify({
      entries: [
        { id: "e1", address: INVOICES, title: "Advertiser payments", scroll: 900 },
        {
          id: "e2",
          address: "/admin/campaigns/c1",
          title: "Lagos launch",
          scroll: 0,
          origin: "e1",
        },
      ],
      current: "e2",
      back: "e1",
    }),
  );
  window.history.replaceState(null, "", INVOICES);
  nav.pathname = "/admin/finance/payments";
  nav.search = "tab=invoices&status=owing&offset=25";
}

beforeEach(() => {
  sessionStorage.clear();
  window.history.replaceState(null, "", "/admin/campaigns/c1");
  nav.pathname = "/admin/campaigns/c1";
  nav.search = "";
  frames = [];
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => frames.push(callback));
  vi.stubGlobal("scrollTo", vi.fn());
  Object.defineProperty(window, "innerHeight", { value: 800, configurable: true });
  setPageHeight(800);
  setScrollY(0);
  setReferrer("");
});
afterEach(() => {
  sessionStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("puts the list back where it was after a Back link, once the page is tall enough", async () => {
  backToInvoices();
  render(page);
  await act(async () => {});
  // The list has not arrived yet: the page is too short to scroll to 900.
  await frame();
  expect(window.scrollTo).not.toHaveBeenCalled();
  // Its rows arrive and the page grows.
  setPageHeight(2400);
  await frame();
  expect(window.scrollTo).toHaveBeenCalledWith(0, 900);
  // Done: nothing keeps scrolling the page afterwards.
  expect(frames).toHaveLength(0);
  expect(current().scroll).toBe(900);
});

it("leaves the page alone when the person scrolls before the list arrives", async () => {
  backToInvoices();
  render(page);
  await act(async () => {});
  window.dispatchEvent(new Event("wheel"));
  setPageHeight(2400);
  await frame();
  expect(window.scrollTo).not.toHaveBeenCalled();
  expect(frames).toHaveLength(0);
});

it("gives up restoring the scroll when the page stays short", async () => {
  const clock = vi.spyOn(Date, "now");
  clock.mockReturnValue(1_000);
  backToInvoices();
  render(page);
  await act(async () => {});
  await frame();
  expect(frames).toHaveLength(1);
  clock.mockReturnValue(1_000 + 2_001);
  await frame();
  expect(frames).toHaveLength(0);
  // Even if the page grows later, the person is not moved.
  setPageHeight(2400);
  expect(window.scrollTo).not.toHaveBeenCalled();
});

it("leads back to the page a full page load came from, only when that page is this site's", async () => {
  // A plain GET form on Campaigns (a full load) led to this campaign.
  const campaigns = { id: "e1", address: "/admin/campaigns?q=lagos", title: "Found", scroll: 0 };
  sessionStorage.setItem(KEY, JSON.stringify({ entries: [campaigns], current: "e1" }));
  setReferrer(`${window.location.origin}/admin/campaigns?q=lagos`);
  const first = render(page);
  expect(await screen.findByRole("link", { name: "Found" })).toHaveAttribute(
    "href",
    "/admin/campaigns?q=lagos",
  );
  first.unmount();

  // The same address opened from another site: no page of this tab led here.
  sessionStorage.setItem(KEY, JSON.stringify({ entries: [campaigns], current: "e1" }));
  window.history.replaceState(null, "", "/admin/campaigns/c1");
  setReferrer("https://mail.example/admin/campaigns?q=lagos");
  render(page);
  await act(async () => {});
  expect(screen.getByRole("link", { name: "Campaigns" })).toHaveAttribute(
    "href",
    "/admin/campaigns",
  );
});

it("saves the scroll when a link is followed and, while scrolling, at most every quarter second", async () => {
  render(page);
  await act(async () => {});
  setScrollY(420);
  // A press that is not on a link saves nothing.
  fireEvent.click(screen.getByRole("button", { name: "Not a link" }));
  expect(current().scroll).toBe(0);
  fireEvent.click(screen.getByRole("link", { name: "Emeka Nwankwo" }));
  expect(current().scroll).toBe(420);

  setScrollY(600);
  window.dispatchEvent(new Event("scroll"));
  setScrollY(640);
  window.dispatchEvent(new Event("scroll"));
  expect(current().scroll).toBe(420);
  await new Promise((resolve) => setTimeout(resolve, 300));
  expect(current().scroll).toBe(640);
});

it("takes browser Back to an entry the trail cannot place as a page with no origin", async () => {
  render(page);
  await act(async () => {});
  // The browser went back to an entry that carries no id and whose address the trail never saw.
  window.history.replaceState(null, "", "/admin/drivers");
  act(() => window.dispatchEvent(new PopStateEvent("popstate")));
  expect(current().address).toBe("/admin/drivers");
  expect(current().origin).toBeUndefined();
  expect(stored().entries).toHaveLength(2);
});

it("keeps the trail when another tab's message is not a sign-out", async () => {
  class Channel {
    static last: Channel;
    onmessage: ((event: MessageEvent) => void) | null = null;
    close = vi.fn();
    constructor() {
      Channel.last = this;
    }
  }
  vi.stubGlobal("BroadcastChannel", Channel);
  const view = render(page);
  await act(async () => {});
  act(() => Channel.last.onmessage?.({ data: { type: "login" } } as MessageEvent));
  act(() => Channel.last.onmessage?.({ data: null } as MessageEvent));
  expect(stored()).not.toBeNull();
  view.unmount();
  expect(Channel.last.close).toHaveBeenCalled();
});

it("names the page it came from after the title arrives, and not a page it has since left", async () => {
  render(page);
  await act(async () => {});
  document.title = "Lagos launch · Cardvert";
  await new Promise((resolve) => setTimeout(resolve, 650));
  expect(current().title).toBe("Lagos launch");
  document.title = "";
});

it("does not give a page the title of the page the person has moved on to", async () => {
  render(page);
  await act(async () => {});
  // The address changed before the title check ran: the title now belongs to another page.
  window.history.replaceState(window.history.state, "", "/admin/drivers");
  document.title = "Drivers · Cardvert";
  await new Promise((resolve) => setTimeout(resolve, 650));
  expect(stored().entries[0].address).toBe("/admin/campaigns/c1");
  expect(stored().entries[0].title).not.toBe("Drivers");
  document.title = "";
});

it("still forgets the trail at sign-out in a browser with no channel between tabs", async () => {
  const channel = Object.getOwnPropertyDescriptor(window, "BroadcastChannel");
  Reflect.deleteProperty(window, "BroadcastChannel");
  try {
    render(page);
    await act(async () => {});
    expect(stored()).not.toBeNull();
    act(() => window.dispatchEvent(new Event("cardvert-driver-logout")));
    expect(sessionStorage.getItem(KEY)).toBeNull();
    expect(screen.getByRole("link", { name: "Campaigns" })).toHaveAttribute(
      "href",
      "/admin/campaigns",
    );
  } finally {
    if (channel) Object.defineProperty(window, "BroadcastChannel", channel);
  }
});
