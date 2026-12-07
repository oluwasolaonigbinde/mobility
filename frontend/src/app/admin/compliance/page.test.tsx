import { cleanup, render, screen, within } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ read: vi.fn(), refusal: undefined as unknown }));
vi.mock("./access", () => ({
  complianceAccess: async () => ({ access: {}, refusal: mocks.refusal }),
}));
vi.mock("./queue", async (original) => ({
  ...(await original<typeof import("./queue")>()),
  readReviews: mocks.read,
}));
vi.mock("@/lib/staff/counts", async (original) => ({
  ...(await original<typeof import("@/lib/staff/counts")>()),
  readSourceCounts: async () => ({ people: 1, cars: 0, artwork: 0, photos: 0, trips: 1 }),
}));

import ReviewsPage from "./page";

const day = 86_400_000;
const ago = (days: number) => new Date(Date.now() - days * day).toISOString();
const rows = {
  drivers: [
    {
      id: "d1",
      kind: "drivers",
      name: "Ada Obi",
      what: "Identity and bank",
      href: "/admin/compliance/drivers/d1",
      at: ago(3),
      order: ago(3),
    },
  ],
  trips: [
    {
      id: "f1",
      kind: "trips",
      name: "Bola Ade",
      what: "Route repeats",
      href: "/admin/compliance/trips/f1",
      at: ago(9),
      order: ago(9),
      due: ago(2),
    },
  ],
} as Record<string, unknown[]>;

beforeEach(() => {
  mocks.refusal = undefined;
  mocks.read.mockReset().mockImplementation(async (kind: string) => {
    const items = rows[kind] ?? [];
    return { items, total: items.length };
  });
});

it("merges every queue oldest first, without the Due column only trips have", async () => {
  render(await ReviewsPage({ searchParams: Promise.resolve({}) }));
  const tabs = within(screen.getByRole("navigation", { name: "Reviews" }));
  expect(tabs.getByRole("link", { name: /All/ })).toHaveTextContent("2");
  const body = screen.getAllByRole("row").slice(1);
  expect(within(body[0]!).getByRole("link", { name: "Bola Ade" })).toHaveAttribute(
    "href",
    "/admin/compliance/trips/f1",
  );
  expect(body[0]).toHaveTextContent("Suspicious trip");
  expect(screen.queryByRole("columnheader", { name: "Due" })).toBeNull();
  expect(screen.queryByText("2 days late")).toBeNull();
  expect(screen.queryByRole("navigation", { name: "Which trips" })).toBeNull();
  expect(within(body[1]!).getByRole("link", { name: "Ada Obi" })).toBeVisible();
});

it("shows Trips with its Due column and a Late filter read on the server (REQ-359 K1)", async () => {
  render(await ReviewsPage({ searchParams: Promise.resolve({ kind: "trips" }) }));
  expect(mocks.read).toHaveBeenCalledWith("trips", 25, 0, false);
  expect(screen.getByRole("columnheader", { name: "Due" })).toBeInTheDocument();
  expect(screen.getByText("2 days late")).toBeVisible();
  const chips = within(screen.getByRole("navigation", { name: "Which trips" }));
  expect(chips.getByRole("link", { name: "All" })).toHaveAttribute("aria-current", "page");
  expect(chips.getByRole("link", { name: "Late" })).toHaveAttribute(
    "href",
    "/admin/compliance?kind=trips&late=1",
  );
});

it("lists only late trips under Late, pages them with the filter kept, and says when none are", async () => {
  const late = Array.from({ length: 25 }, (_, index) => ({
    ...(rows.trips![0] as object),
    id: `f${index}`,
    name: `Driver ${index}`,
  }));
  mocks.read.mockImplementation(async () => ({ items: late, total: 30 }));
  render(await ReviewsPage({ searchParams: Promise.resolve({ kind: "trips", late: "1" }) }));
  expect(mocks.read).toHaveBeenCalledWith("trips", 25, 0, true);
  expect(
    within(screen.getByRole("navigation", { name: "Which trips" })).getByRole("link", {
      name: "Late",
    }),
  ).toHaveAttribute("aria-current", "page");
  const next = screen.getByRole("link", { name: /Next/ });
  expect(next.getAttribute("href")).toContain("late=1");
  expect(next.getAttribute("href")).toContain("offset=25");
  cleanup();
  mocks.read.mockImplementation(async () => ({ items: [], total: 0 }));
  render(await ReviewsPage({ searchParams: Promise.resolve({ kind: "trips", late: "1" }) }));
  expect(screen.getByText("No trip is past its review.")).toBeVisible();
});

it("ignores the Late filter on any other kind", async () => {
  render(await ReviewsPage({ searchParams: Promise.resolve({ kind: "drivers", late: "1" }) }));
  expect(mocks.read).toHaveBeenCalledWith("drivers", 25, 0, false);
  expect(screen.queryByRole("navigation", { name: "Which trips" })).toBeNull();
});

it("shows one queue without the due column when it has no deadline", async () => {
  render(await ReviewsPage({ searchParams: Promise.resolve({ kind: "drivers" }) }));
  expect(mocks.read).toHaveBeenCalledWith("drivers", 25, 0, false);
  expect(screen.queryByRole("columnheader", { name: "Due" })).toBeNull();
  expect(screen.getByRole("cell", { name: "Identity and bank" })).toBeVisible();
});

it("says a failed queue is unavailable, never empty", async () => {
  mocks.read.mockResolvedValue(undefined);
  render(await ReviewsPage({ searchParams: Promise.resolve({}) }));
  expect(screen.queryByText("Nothing waiting.")).toBeNull();
  expect(screen.getByRole("alert")).toHaveTextContent("Unavailable");
});

it("refuses staff outside Compliance", async () => {
  mocks.refusal = <h1>This belongs to Compliance</h1>;
  render(await ReviewsPage({ searchParams: Promise.resolve({}) }));
  expect(screen.getByRole("heading", { name: "This belongs to Compliance" })).toBeVisible();
  expect(mocks.read).not.toHaveBeenCalled();
});
