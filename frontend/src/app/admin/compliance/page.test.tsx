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

import { shortDay } from "@/lib/staff/format";
import ReviewsPage from "./page";

const day = 86_400_000;
const ago = (days: number) => new Date(Date.now() - days * day).toISOString();
const rows = {
  drivers: [
    {
      id: "d1",
      kind: "drivers",
      name: "Ada Obi",
      what: "Application",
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

const options = (name: string) =>
  within(screen.getByRole("combobox", { name }))
    .getAllByRole("option")
    .map((option) => [option.getAttribute("value"), option.textContent]);

it("merges every queue oldest first, without the Review by column only trips have", async () => {
  render(await ReviewsPage({ searchParams: Promise.resolve({}) }));
  expect(screen.queryByRole("navigation", { name: "Reviews" })).toBeNull();
  expect(options("Type")).toEqual([
    ["", "All (2)"],
    ["drivers", "Drivers (1)"],
    ["cars", "Cars (0)"],
    ["artwork", "Artwork (0)"],
    ["installations", "Installations (0)"],
    ["trips", "Trips (1)"],
  ]);
  expect(screen.getByRole("combobox", { name: "Type" })).toHaveValue("");
  expect(screen.getAllByRole("columnheader").map((th) => th.textContent)).toEqual([
    "Name",
    "Type",
    "Details",
    "Received",
  ]);
  const body = screen.getAllByRole("row").slice(1);
  expect(within(body[0]!).getByRole("link", { name: "Bola Ade" })).toHaveAttribute(
    "href",
    "/admin/compliance/trips/f1",
  );
  expect(within(body[0]!).getAllByRole("cell")[1]).toHaveTextContent(/^Trip$/);
  expect(screen.queryByRole("columnheader", { name: "Review by" })).toBeNull();
  // The late trip is marked here too, beside its day.
  expect(within(body[0]!).getAllByRole("cell").at(-1)).toHaveTextContent(/Late$/);
  expect(screen.getAllByText("Late", { selector: ".staff-chip" })).toHaveLength(1);
  expect(screen.queryByRole("combobox", { name: "Review by" })).toBeNull();
  expect(within(body[1]!).getByRole("link", { name: "Ada Obi" })).toBeVisible();
});

it("shows Trips with its Review by column and a Late filter read on the server (REQ-359 K1)", async () => {
  render(await ReviewsPage({ searchParams: Promise.resolve({ kind: "trips" }) }));
  expect(mocks.read).toHaveBeenCalledWith("trips", 25, 0, false);
  expect(screen.getByRole("columnheader", { name: "Review by" })).toBeInTheDocument();
  expect(screen.getByText("Late", { selector: ".staff-chip" })).toBeVisible();
  expect(screen.getByRole("combobox", { name: "Type" })).toHaveValue("trips");
  expect(options("Review by")).toEqual([
    ["", "Any day"],
    ["1", "Late"],
  ]);
  expect(screen.getByRole("combobox", { name: "Review by" })).toHaveValue("");
  expect(screen.getAllByRole("columnheader").map((th) => th.textContent)).toEqual([
    "Name",
    "Details",
    "Received",
    "Review by",
  ]);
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
  expect(screen.getByRole("combobox", { name: "Review by" })).toHaveValue("1");
  const next = screen.getByRole("link", { name: /Next/ });
  expect(next.getAttribute("href")).toContain("late=1");
  expect(next.getAttribute("href")).toContain("offset=25");
  cleanup();
  mocks.read.mockImplementation(async () => ({ items: [], total: 0 }));
  render(await ReviewsPage({ searchParams: Promise.resolve({ kind: "trips", late: "1" }) }));
  expect(screen.getByText("No late trips.")).toBeVisible();
});

it("ignores the Late filter on any other kind", async () => {
  render(await ReviewsPage({ searchParams: Promise.resolve({ kind: "drivers", late: "1" }) }));
  expect(mocks.read).toHaveBeenCalledWith("drivers", 25, 0, false);
  expect(screen.queryByRole("combobox", { name: "Review by" })).toBeNull();
});

it("lists drivers without a Type or an empty Details column, and says only a renewal", async () => {
  render(await ReviewsPage({ searchParams: Promise.resolve({ kind: "drivers" }) }));
  expect(mocks.read).toHaveBeenCalledWith("drivers", 25, 0, false);
  expect(screen.queryByRole("columnheader", { name: "Review by" })).toBeNull();
  expect(screen.getAllByRole("columnheader").map((th) => th.textContent)).toEqual([
    "Name",
    "Received",
  ]);
  expect(screen.queryByText("Application")).toBeNull();
  cleanup();
  const driver = rows.drivers![0] as object;
  mocks.read.mockResolvedValue({
    items: [driver, { ...driver, id: "d2", name: "Uche Eze", what: "Renewal" }],
    total: 2,
  });
  render(await ReviewsPage({ searchParams: Promise.resolve({ kind: "drivers" }) }));
  expect(screen.getByRole("columnheader", { name: "Details" })).toBeInTheDocument();
  expect(screen.getByRole("cell", { name: "Renewal" })).toBeVisible();
  expect(screen.queryByText("Application")).toBeNull();
});

it("says a failed queue is unavailable, never empty", async () => {
  mocks.read.mockResolvedValue(undefined);
  render(await ReviewsPage({ searchParams: Promise.resolve({}) }));
  expect(screen.queryByText("Nothing waiting.")).toBeNull();
  expect(screen.getByRole("alert")).toHaveTextContent("Couldn't load reviews.");
});

it("refuses staff outside Compliance", async () => {
  mocks.refusal = <h1>This belongs to Compliance</h1>;
  render(await ReviewsPage({ searchParams: Promise.resolve({}) }));
  expect(screen.getByRole("heading", { name: "This belongs to Compliance" })).toBeVisible();
  expect(mocks.read).not.toHaveBeenCalled();
});

it("says when each trip is due, marks it Late once passed, and nothing without a usable deadline", async () => {
  const soon = new Date(Date.now() + 3 * day).toISOString();
  const passed = ago(1.5);
  const trip = rows.trips![0] as Record<string, unknown>;
  mocks.read.mockImplementation(async () => ({
    items: [
      { ...trip, id: "f1", name: "Due soon", due: soon },
      { ...trip, id: "f2", name: "One day late", due: passed },
      { ...trip, id: "f3", name: "Bad deadline", due: "not a date" },
      { ...trip, id: "f4", name: "No deadline", due: undefined, at: "not a date" },
    ],
    total: 4,
  }));
  render(await ReviewsPage({ searchParams: Promise.resolve({ kind: "trips" }) }));
  const cells = (name: string) => {
    const row = screen.getByRole("link", { name }).closest("tr")!;
    return within(row).getAllByRole("cell");
  };
  expect(cells("Due soon").at(-1)).toHaveTextContent(`Review by ${shortDay(soon)}`);
  expect(within(cells("Due soon").at(-1)!).queryByText("Late")).toBeNull();
  expect(cells("One day late").at(-1)).toHaveTextContent(`Review by ${shortDay(passed)}Late`);
  expect(cells("Bad deadline").at(-1)).toHaveTextContent(/^$/);
  expect(cells("No deadline").at(-1)).toHaveTextContent(/^$/);
  // A row whose received day cannot be read shows a dash, not a made-up day.
  expect(cells("No deadline").at(-2)).toHaveTextContent("—");
});

it("orders rows waiting since the same moment by id, and shows a type without details", async () => {
  const at = ago(4);
  mocks.read.mockImplementation(async (kind: string) =>
    kind === "artwork"
      ? {
          items: [
            { id: "b", kind, name: "Second", href: "/b", at, order: at },
            { id: "a", kind, name: "First", href: "/a", at, order: at, what: "Logo" },
          ],
          total: 2,
        }
      : { items: [], total: 0 },
  );
  render(await ReviewsPage({ searchParams: Promise.resolve({}) }));
  const body = screen.getAllByRole("row").slice(1);
  expect(body[0]).toHaveTextContent("First");
  expect(body[0]).toHaveTextContent("Logo");
  expect(body[1]).toHaveTextContent("Second");
  // Details shows a dash when the row has none; the Name header keeps its meaning.
  expect(within(body[1]!).getAllByRole("cell")[2]).toHaveTextContent("—");
  cleanup();
  render(await ReviewsPage({ searchParams: Promise.resolve({ kind: "artwork" }) }));
  expect(screen.getByRole("columnheader", { name: "Name" })).toBeVisible();
  expect(screen.queryByRole("columnheader", { name: "Type" })).toBeNull();
});

it("names a car by its plate, with its driver beneath, and says the kind on a phone", async () => {
  mocks.read.mockImplementation(async (kind: string) => ({
    items:
      kind === "cars"
        ? [
            {
              id: "v1",
              kind,
              name: "KJA-123",
              what: "Toyota Corolla",
              more: "Ada Obi",
              href: "/admin/compliance/cars/v1",
              at: ago(1),
              order: ago(1),
            },
          ]
        : [],
    total: kind === "cars" ? 1 : 0,
  }));
  render(await ReviewsPage({ searchParams: Promise.resolve({}) }));
  expect(screen.getByRole("link", { name: "KJA-123" })).toHaveAttribute(
    "href",
    "/admin/compliance/cars/v1",
  );
  expect(screen.getByText("Ada Obi")).toHaveClass("staff-sub");
  expect(screen.getAllByRole("cell")[2]).toHaveTextContent("Car, Toyota CorollaAda Obi");
});
