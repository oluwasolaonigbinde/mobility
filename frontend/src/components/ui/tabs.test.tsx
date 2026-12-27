import { render, screen, within } from "@testing-library/react";
import { expect, it } from "vitest";
import { FilterChips, ViewTabs } from "./tabs";

const tabItems = (active: number) =>
  ["Complaints", "Trip disputes", "Driver contact"].map((label, index) => ({
    href: `/${index}`,
    label,
    active: index === active,
  }));

it("marks the current tab", () => {
  render(<ViewTabs label="Views" items={tabItems(2)} />);
  expect(screen.getByRole("link", { name: "Driver contact" })).toHaveAttribute(
    "aria-current",
    "page",
  );
  expect(screen.getByRole("link", { name: "Complaints" })).not.toHaveAttribute("aria-current");
});

it("wraps a row too long for the screen instead of cutting it, each label whole", () => {
  render(<ViewTabs label="Views" items={tabItems(0)} />);
  const row = screen.getByRole("navigation", { name: "Views" });
  // No sideways scroll: the tabs wrap onto another line, and a label never breaks.
  expect(row).not.toHaveClass("overflow-x-auto");
  expect(row.firstElementChild).toHaveClass("flex-wrap");
  for (const tab of within(row).getAllByRole("link")) expect(tab).toHaveClass("whitespace-nowrap");
  render(<FilterChips label="Show" items={tabItems(1)} />);
  const chips = screen.getByRole("navigation", { name: "Show" });
  expect(chips).toHaveClass("flex-wrap");
  for (const chip of within(chips).getAllByRole("link"))
    expect(chip).toHaveClass("whitespace-nowrap");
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

it("shows the filter's lead-in only when it is given one", () => {
  const { rerender } = render(<FilterChips label="Campaigns" items={tabItems(0)} />);
  expect(screen.queryByText("Show")).not.toBeInTheDocument();
  rerender(<FilterChips label="Campaigns" visibleLabel="Show" items={tabItems(0)} />);
  expect(screen.getByText("Show")).toBeVisible();
});
