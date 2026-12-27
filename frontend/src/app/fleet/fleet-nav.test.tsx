import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { FleetNav } from "./fleet-nav";

const path = vi.hoisted(() => ({ current: "/fleet" }));
vi.mock("next/navigation", () => ({ usePathname: () => path.current }));

describe("fleet navigation", () => {
  beforeEach(() => {
    path.current = "/fleet";
  });

  it.each([
    ["/fleet", "Home", "Bank account"],
    ["/fleet/bank-account", "Bank account", "Home"],
  ])("marks only the page that is open at %s", (current, open, other) => {
    path.current = current;
    render(<FleetNav />);
    expect(screen.getByRole("link", { name: open })).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("link", { name: other })).not.toHaveAttribute("aria-current");
  });
});
