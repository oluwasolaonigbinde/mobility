import { render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Pathways } from "./pathways";

describe("driver pay introduction", () => {
  beforeEach(() =>
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        observe() {}
        disconnect() {}
      },
    ),
  );
  afterEach(() => vi.unstubAllGlobals());
  it("explains weekly pay by hours, with no amount, beside the application link", () => {
    render(<Pathways />);
    const heading = screen.getByRole("heading", { name: "Earn from the driving you already do" });
    const card = heading.closest("article")!;
    expect(
      within(card).getByText("Earn a weekly amount for 40 hours in the campaign area"),
    ).toBeInTheDocument();
    expect(
      within(card).getByText("Fewer hours pay a share; more hours pay nothing extra"),
    ).toBeInTheDocument();
    expect(
      within(card).getByText(
        "Paid every week, usually on Monday, for the week that ended on Sunday",
      ),
    ).toBeInTheDocument();
    expect(card).not.toHaveTextContent(/miles|daily/i);
    expect(within(card).getByRole("link", { name: "Apply to drive" })).toHaveAttribute(
      "href",
      "/apply",
    );
    expect(within(card).getByRole("link", { name: "Register your fleet" })).toHaveAttribute(
      "href",
      "/register/fleet",
    );
    expect(card).not.toHaveTextContent("₦");
  });
});
