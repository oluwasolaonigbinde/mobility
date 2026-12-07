import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { TRAIL_PREFIX } from "@/lib/staff/back-trail";

const nav = vi.hoisted(() => ({ push: vi.fn(), pathname: "/admin/campaigns/c1", search: "" }));
vi.mock("next/navigation", () => ({
  usePathname: () => nav.pathname,
  useSearchParams: () => new URLSearchParams(nav.search),
  useRouter: () => ({ push: nav.push }),
}));

import { BackLink } from "./back-link";
import { BackTrail, clearTrails, RefusalMark } from "./back-trail-recorder";

const KEY = `${TRAIL_PREFIX}u1:abc`;
const FALLBACK = { label: "Campaigns", href: "/admin/campaigns" };
const INVOICES = "/admin/finance/payments?tab=invoices&status=owing&offset=25";

function page(refusal = false) {
  return (
    <BackTrail storageKey={KEY}>
      {refusal ? <RefusalMark /> : <BackLink fallback={FALLBACK} />}
    </BackTrail>
  );
}

class FakeBroadcastChannel {
  static instances: FakeBroadcastChannel[] = [];
  onmessage: ((event: MessageEvent) => void) | null = null;
  close = vi.fn();
  constructor(public readonly name: string) {
    FakeBroadcastChannel.instances.push(this);
  }
}

const stored = () => JSON.parse(sessionStorage.getItem(KEY) ?? "null");

beforeEach(() => {
  sessionStorage.clear();
  window.history.replaceState(null, "", "/admin/campaigns/c1");
  nav.push.mockReset();
  nav.pathname = "/admin/campaigns/c1";
  nav.search = "";
});
afterEach(() => {
  sessionStorage.clear();
  FakeBroadcastChannel.instances = [];
  vi.unstubAllGlobals();
});

it("is the fixed fallback with no trail, and in the markup sent before JavaScript runs", async () => {
  const html = renderToString(page());
  expect(html).toContain('href="/admin/campaigns"');
  expect(html).toContain(">Campaigns<");

  render(page());
  await act(async () => {});
  const link = screen.getByRole("link", { name: "Campaigns" });
  expect(link).toHaveAttribute("href", "/admin/campaigns");
  expect(screen.getByRole("navigation", { name: "Back" })).toContainElement(link);
});

it("shows the page this tab came from and goes back to its address", async () => {
  // The tab was on Invoices page 2, then opened the campaign (this history entry, e2).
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
    }),
  );
  window.history.replaceState({ __staffTrail: "e2" }, "", "/admin/campaigns/c1");
  render(page());
  const link = await screen.findByRole("link", { name: "Advertiser payments" });
  expect(link).toHaveAttribute("href", INVOICES);

  fireEvent.click(link);
  expect(nav.push).toHaveBeenCalledWith(INVOICES, { scroll: false });
  expect(JSON.parse(sessionStorage.getItem(KEY)!).back).toBe("e1");
});

it("starts a new trail for a pasted address and records it under this sign-in only", async () => {
  sessionStorage.setItem(`${TRAIL_PREFIX}u1:old-sign-in`, "{}");
  sessionStorage.setItem("unrelated", "kept");
  render(page());
  await act(async () => {});
  expect(screen.getByRole("link", { name: "Campaigns" })).toHaveAttribute(
    "href",
    "/admin/campaigns",
  );
  expect(sessionStorage.getItem(`${TRAIL_PREFIX}u1:old-sign-in`)).toBeNull();
  expect(sessionStorage.getItem("unrelated")).toBe("kept");
  const stored = JSON.parse(sessionStorage.getItem(KEY)!);
  expect(stored.entries).toHaveLength(1);
  // The entry's id is in its own history state, beside whatever the router keeps there.
  expect((window.history.state as Record<string, unknown>).__staffTrail).toBe(stored.current);

  clearTrails();
  expect(sessionStorage.getItem(KEY)).toBeNull();
});

it("is the fallback outside the staff shell, and nothing when there is no fallback", () => {
  const { container, rerender } = render(<BackLink fallback={FALLBACK} />);
  expect(screen.getByRole("link", { name: "Campaigns" })).toBeVisible();
  rerender(<BackLink />);
  expect(container).toBeEmptyDOMElement();
});

it("records the browser's own address, not the query as re-encoded by the router", async () => {
  window.history.replaceState(null, "", "/admin/finance/payments?q=Marula%20Kitchens");
  nav.pathname = "/admin/finance/payments";
  nav.search = "q=Marula+Kitchens";
  render(page());
  await act(async () => {});
  expect(stored().entries[0].address).toBe("/admin/finance/payments?q=Marula%20Kitchens");
  // Its scroll is saved: the saved address and the address bar are the same text.
  Object.defineProperty(window, "scrollY", { value: 640, configurable: true });
  window.dispatchEvent(new Event("pagehide"));
  expect(stored().entries[0].scroll).toBe(640);
  Object.defineProperty(window, "scrollY", { value: 0, configurable: true });
});

it("goes to the fixed fallback when the stored page is not a staff page", async () => {
  sessionStorage.setItem(
    KEY,
    JSON.stringify({
      entries: [
        { id: "e1", address: "/admin/../login", title: "Sign in", scroll: 0 },
        { id: "e2", address: "/admin/campaigns/c1", title: "Lagos", scroll: 0, origin: "e1" },
      ],
      current: "e2",
    }),
  );
  window.history.replaceState({ __staffTrail: "e2" }, "", "/admin/campaigns/c1");
  render(page());
  await act(async () => {});
  expect(screen.getByRole("link", { name: "Campaigns" })).toHaveAttribute(
    "href",
    "/admin/campaigns",
  );
});

it("falls back for a record opened from a page that said This belongs to", async () => {
  window.history.replaceState(null, "", "/admin/administration");
  nav.pathname = "/admin/administration";
  const { rerender } = render(page(true));
  await act(async () => {});
  expect(stored().entries[0].refused).toBe(true);
  // Global search on the refusal opens a campaign (a new history entry).
  window.history.pushState(null, "", "/admin/campaigns/c1");
  nav.pathname = "/admin/campaigns/c1";
  rerender(page());
  await act(async () => {});
  expect(stored().entries).toHaveLength(2);
  expect(screen.getByRole("link", { name: "Campaigns" })).toHaveAttribute(
    "href",
    "/admin/campaigns",
  );
});

it("forgets the trail at sign-out, here and in another tab, and writes nothing after", async () => {
  vi.stubGlobal("BroadcastChannel", FakeBroadcastChannel);
  render(page());
  await act(async () => {});
  expect(stored()).not.toBeNull();
  // This tab signed out (the existing logout event); leaving the page writes nothing.
  act(() => window.dispatchEvent(new Event("cardvert-driver-logout")));
  expect(sessionStorage.getItem(KEY)).toBeNull();
  window.dispatchEvent(new Event("pagehide"));
  window.dispatchEvent(new Event("scroll"));
  await new Promise((resolve) => setTimeout(resolve, 700));
  expect(sessionStorage.getItem(KEY)).toBeNull();
  cleanup();
  sessionStorage.clear();

  // Another tab of this browser signed out: its message clears this tab's trail too.
  render(page());
  await act(async () => {});
  expect(stored()).not.toBeNull();
  const channel = FakeBroadcastChannel.instances.at(-1)!;
  expect(channel.name).toBe("cardvert-driver-session");
  act(() => channel.onmessage?.({ data: { type: "logout", sender: "other-tab" } } as MessageEvent));
  expect(sessionStorage.getItem(KEY)).toBeNull();
  window.dispatchEvent(new Event("pagehide"));
  expect(sessionStorage.getItem(KEY)).toBeNull();
});
