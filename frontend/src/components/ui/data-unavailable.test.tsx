import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { DataUnavailable } from "./data-unavailable";

describe("section unavailable presentation", () => {
  it.each(["operational", "protocol"] as const)(
    "offers a native full-navigation retry for transient %s failures",
    (reason) => {
      render(
        <DataUnavailable
          what="Your campaigns"
          reason={reason}
          retryHref="/advertiser/campaigns/one"
        />,
      );
      expect(screen.getByRole("status")).toHaveTextContent(
        "Your campaigns couldn't be loaded. Try again",
      );
      const retry = screen.getByRole("link", { name: "Try again" });
      expect(retry).toHaveAttribute("href", "/advertiser/campaigns/one");
      expect(retry).not.toHaveAttribute("data-nextjs-router");
    },
  );
  it("presents sparse results as a normal waiting state without hiding other sections", () => {
    render(
      <DataUnavailable
        what="Your results"
        reason="insufficient"
        retryHref="/advertiser/campaigns/one"
      />,
    );
    expect(screen.getByText("Results appear after more trips are recorded.")).toBeInTheDocument();
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
    expect(document.body).not.toHaveTextContent(/privacy|floor|unavailable/i);
  });
  it.each([
    ["forbidden", "Your reports can't be shown. Your account doesn't have access."],
    ["missing", "Your reports couldn't be found."],
  ] as const)("explains %s concisely without a pointless retry", (reason, detail) => {
    render(
      <DataUnavailable
        what="Your reports"
        reason={reason}
        retryHref="/advertiser"
        className="mt-6"
      />,
    );
    expect(screen.getByRole("status")).toHaveClass("mt-6");
    expect(screen.getByText(detail)).toBeInTheDocument();
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
    expect(document.body).not.toHaveTextContent(/sample|demo|synthetic/i);
  });
  it("adds no box of its own inside a panel", () => {
    const { rerender } = render(
      <DataUnavailable what="Your pay" reason="operational" retryHref="/driver" />,
    );
    expect(screen.getByRole("status")).toHaveClass("p-5");
    rerender(
      <DataUnavailable
        what="Your pay"
        reason="operational"
        retryHref="/driver"
        plain
        className="mt-2"
      />,
    );
    expect(screen.getByRole("status").className).toBe("mt-2");
    expect(screen.getByRole("link", { name: "Try again" })).toHaveAttribute("href", "/driver");
  });
});
