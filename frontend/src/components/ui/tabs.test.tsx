import { act, render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { ViewTabs } from "./tabs";

const tabItems = (active: number) =>
  ["Complaints", "Trip disputes", "Driver contact"].map((label, index) => ({
    href: `/${index}`,
    label,
    active: index === active,
  }));

/** Three 120px tabs in a 200px row: lays them out for the scroll code to measure. */
function layOut() {
  const row = screen.getByRole("navigation", { name: "Views" });
  Object.defineProperty(row, "scrollWidth", { configurable: true, value: 360 });
  Object.defineProperty(row, "clientWidth", { configurable: true, value: 200 });
  row.getBoundingClientRect = () => ({ left: 0 }) as DOMRect;
  screen.getAllByRole("link").forEach((tab, index) => {
    Object.defineProperty(tab, "offsetWidth", { configurable: true, value: 120 });
    tab.getBoundingClientRect = () => ({ left: index * 120 - row.scrollLeft }) as DOMRect;
  });
  return row;
}

it("scrolls the current tab fully into view, starting the row at a tab's edge", () => {
  const { rerender } = render(<ViewTabs label="Views" items={tabItems(0)} />);
  const row = layOut();
  rerender(<ViewTabs label="Views" items={tabItems(2)} />);
  // The last tab ends at 360: the row starts at its own edge, never mid-way through a tab.
  expect(row.scrollLeft).toBe(240);
  expect(screen.getByRole("link", { name: "Driver contact" })).toHaveAttribute(
    "aria-current",
    "page",
  );
  rerender(<ViewTabs label="Views" items={tabItems(1)} />);
  expect(row.scrollLeft).toBe(120);
  rerender(<ViewTabs label="Views" items={tabItems(0)} />);
  expect(row.scrollLeft).toBe(0);
});

it("shows a count only above zero", () => {
  render(
    <ViewTabs
      label="Views"
      items={[
        { href: "/a", label: "Invoices", active: true, count: 0 },
        { href: "/b", label: "Received", active: false, count: 3 },
      ]}
    />,
  );
  expect(screen.getByRole("link", { name: "Invoices" })).toHaveTextContent(/^Invoices$/);
  expect(screen.getByRole("link", { name: /Received/ })).toHaveTextContent("Received3");
});

it("marks the side where tabs are out of sight, and clears it once all show", () => {
  render(
    <ViewTabs
      label="Views"
      items={["One", "Two", "Three"].map((label, index) => ({
        href: `/${index}`,
        label,
        active: index === 0,
      }))}
    />,
  );
  const row = screen.getByRole("navigation", { name: "Views" });
  const size = (scrollWidth: number, clientWidth: number, scrollLeft: number) => {
    Object.defineProperty(row, "scrollWidth", { configurable: true, value: scrollWidth });
    Object.defineProperty(row, "clientWidth", { configurable: true, value: clientWidth });
    row.scrollLeft = scrollLeft;
  };
  size(600, 360, 0);
  act(() => void window.dispatchEvent(new Event("resize")));
  expect(row).toHaveAttribute("data-more", "end");
  size(600, 360, 120);
  act(() => void row.dispatchEvent(new Event("scroll")));
  expect(row).toHaveAttribute("data-more", "both");
  size(600, 360, 240);
  act(() => void row.dispatchEvent(new Event("scroll")));
  expect(row).toHaveAttribute("data-more", "start");
  size(360, 360, 0);
  act(() => void window.dispatchEvent(new Event("resize")));
  expect(row).not.toHaveAttribute("data-more");
});
