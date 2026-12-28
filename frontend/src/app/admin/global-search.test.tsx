import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ search: vi.fn() }));
vi.mock("./global-search-actions", () => ({ searchAdmin: mocks.search }));
import { GlobalSearch } from "./global-search";
beforeEach(() => {
  vi.useFakeTimers();
  mocks.search.mockReset();
});
afterEach(() => {
  vi.useRealTimers();
});
/** Types the words and waits for the search to answer. */
async function find(words: string) {
  render(<GlobalSearch />);
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: words } });
  await act(async () => {
    vi.advanceTimersByTime(300);
  });
}
it("waits 300 ms and two characters, exposes named links and closes on Escape", async () => {
  mocks.search.mockResolvedValue([
    { name: "Drivers", items: [{ name: "Ada", href: "/admin/drivers/ada" }] },
  ]);
  render(<GlobalSearch />);
  const input = screen.getByRole("searchbox");
  fireEvent.change(input, { target: { value: "A" } });
  await act(async () => {
    vi.advanceTimersByTime(500);
  });
  expect(mocks.search).not.toHaveBeenCalled();
  fireEvent.change(input, { target: { value: "Ada" } });
  await act(async () => {
    vi.advanceTimersByTime(299);
  });
  expect(mocks.search).not.toHaveBeenCalled();
  await act(async () => {
    vi.advanceTimersByTime(1);
  });
  expect(screen.getByRole("link", { name: "Ada" })).toHaveAttribute("href", "/admin/drivers/ada");
  fireEvent.keyDown(input, { key: "Escape" });
  expect(screen.queryByRole("link", { name: "Ada" })).toBeNull();
});
it("ignores an older result after the query changes", async () => {
  let resolveOld!: (value: unknown) => void;
  mocks.search
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveOld = resolve;
        }),
    )
    .mockResolvedValueOnce([
      { name: "Drivers", items: [{ name: "Musa", href: "/admin/drivers/musa" }] },
    ]);
  render(<GlobalSearch />);
  const input = screen.getByRole("searchbox");
  fireEvent.change(input, { target: { value: "Ada" } });
  await act(async () => {
    vi.advanceTimersByTime(300);
  });
  fireEvent.change(input, { target: { value: "Musa" } });
  await act(async () => {
    vi.advanceTimersByTime(300);
  });
  await act(async () => {
    resolveOld([{ name: "Drivers", items: [{ name: "Ada", href: "/admin/drivers/ada" }] }]);
  });
  expect(screen.getByRole("link", { name: "Musa" })).toBeTruthy();
  expect(screen.queryByRole("link", { name: "Ada" })).toBeNull();
});
it("reports a failed search, runs it again on request and hides results when cleared", async () => {
  mocks.search.mockRejectedValueOnce(new Error("down"));
  await find("Ada");
  expect(screen.getByRole("alert")).toHaveTextContent("Search couldn't load.");
  mocks.search.mockResolvedValueOnce([
    { name: "Drivers", items: [{ name: "Ada", href: "/admin/drivers/ada" }] },
  ]);
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await act(async () => {
    vi.advanceTimersByTime(300);
  });
  expect(mocks.search).toHaveBeenCalledTimes(2);
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.getByRole("link", { name: "Ada" })).toBeVisible();
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: "" } });
  expect(screen.queryByRole("link", { name: "Ada" })).toBeNull();
});

it("says one line when every group failed", async () => {
  mocks.search.mockResolvedValue([
    { name: "Drivers", items: [], unavailable: true },
    { name: "Cars", items: [], unavailable: true },
  ]);
  await find("Ada");
  expect(screen.getAllByRole("alert")).toHaveLength(1);
  expect(screen.getByRole("alert")).toHaveTextContent("Search couldn't load.");
  expect(screen.queryByRole("heading")).toBeNull();
});

it("leaves empty groups out, and never says nothing was found while a group failed", async () => {
  mocks.search.mockResolvedValue([
    { name: "Drivers", items: [], unavailable: true },
    { name: "Cars", items: [] },
  ]);
  await find("Ada");
  expect(screen.getByRole("heading", { name: "Drivers" })).toBeVisible();
  expect(screen.getByRole("alert")).toHaveTextContent("These results couldn't be loaded.");
  expect(screen.queryByRole("heading", { name: "Cars" })).toBeNull();
  expect(screen.queryByText(/Nothing found/)).toBeNull();
});

it("says in one line that nothing was found", async () => {
  mocks.search.mockResolvedValue([
    { name: "Drivers", items: [] },
    { name: "Cars", items: [] },
  ]);
  await find("Zebra");
  expect(screen.getByText("Nothing found for “Zebra”.")).toBeVisible();
  expect(screen.queryByRole("heading")).toBeNull();
});
