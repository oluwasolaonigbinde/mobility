import { act, fireEvent, render, screen } from "@testing-library/react";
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
import { BackTrail, clearTrails } from "./back-trail-recorder";

const KEY = `${TRAIL_PREFIX}u1:abc`;
const FALLBACK = { label: "Campaigns", href: "/admin/campaigns" };
const INVOICES = "/admin/finance/payments?tab=invoices&status=owing&offset=25";

function page() {
  return (
    <BackTrail storageKey={KEY}>
      <BackLink fallback={FALLBACK} />
    </BackTrail>
  );
}

beforeEach(() => {
  sessionStorage.clear();
  window.history.replaceState(null, "", "/admin/campaigns/c1");
  nav.push.mockReset();
  nav.pathname = "/admin/campaigns/c1";
});
afterEach(() => sessionStorage.clear());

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
