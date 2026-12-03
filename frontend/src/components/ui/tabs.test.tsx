import { act, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ViewTabs } from "./tabs";

const originalScroll = HTMLElement.prototype.scrollIntoView;
afterEach(() => {
  HTMLElement.prototype.scrollIntoView = originalScroll;
});

it("keeps the newly selected view visible when navigation reuses the tabs", () => {
  const scrolled: string[] = [];
  HTMLElement.prototype.scrollIntoView = vi.fn(function (this: HTMLElement) {
    scrolled.push(this.textContent ?? "");
  });
  const items = [
    { href: "/first", label: "First", active: true },
    { href: "/last", label: "Last", active: false },
  ];
  const { rerender } = render(<ViewTabs label="Views" items={items} />);
  expect(scrolled).toEqual(["First"]);
  rerender(
    <ViewTabs
      label="Views"
      items={items.map((item) => ({ ...item, active: item.href === "/last" }))}
    />,
  );
  expect(screen.getByRole("link", { name: "Last" })).toHaveAttribute("aria-current", "page");
  expect(scrolled).toEqual(["First", "Last"]);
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
