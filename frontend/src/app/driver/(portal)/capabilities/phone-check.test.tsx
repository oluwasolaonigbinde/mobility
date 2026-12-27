import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { EMPTY_CAPABILITY_SNAPSHOT, type CapabilitySnapshot } from "@/lib/pwa/capability-contract";

const probes = vi.hoisted(() => ({
  snapshot: {} as CapabilitySnapshot,
  checkAll: vi.fn(),
}));
vi.mock("./use-capability-probes", async () => {
  const { assessPilotPwa } = await vi.importActual<typeof import("@/lib/pwa/capability-contract")>(
    "@/lib/pwa/capability-contract",
  );
  return {
    useCapabilityProbes: () => ({
      snapshot: probes.snapshot,
      passiveReady: true,
      busy: null,
      notice: "Run each probe on the test device.",
      assessment: assessPilotPwa(probes.snapshot),
      report: '{"contractVersion":"r14-a-v2"}',
      checkAll: probes.checkAll,
    }),
  };
});

import { PhoneCheck } from "./phone-check";
import DriverCapabilityPage from "./page";

function row(label: string) {
  return screen.getByText(label).closest("li") as HTMLElement;
}

describe("driver Phone check (D38b)", () => {
  beforeEach(() => {
    probes.snapshot = {
      ...EMPTY_CAPABILITY_SNAPSHOT,
      secureContext: true,
      manifestLinked: true,
      displayMode: "browser",
    };
    probes.checkAll.mockReset().mockResolvedValue(undefined);
  });

  it("shows only what is known, the problems first, and no probe codes or raw report", async () => {
    const { rerender } = render(<PhoneCheck />);

    expect(screen.getByRole("heading", { name: "Phone settings check" })).toBeInTheDocument();
    // Installation is observed passively; the others wait for the explicit press.
    expect(within(row("Cardvert is on your home screen")).getByText("No")).toBeInTheDocument();
    expect(screen.queryByText("Location is allowed")).not.toBeInTheDocument();
    expect(screen.queryByText("Not checked yet")).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Help" })).toHaveAttribute("href", "/driver/help");
    expect(document.body.textContent).not.toMatch(/R14-A|LOCATION_UNPROBED|contractVersion/);

    probes.snapshot = {
      ...probes.snapshot,
      location: "denied",
      wakeLock: "pass",
      indexedDb: "pass",
      durableQueue: "pass",
      webLocks: "pass",
      session: "valid",
    };
    await act(async () =>
      fireEvent.click(screen.getByRole("button", { name: "Check this phone" })),
    );
    rerender(<PhoneCheck />);

    expect(probes.checkAll).toHaveBeenCalledOnce();
    expect(within(row("Location is allowed")).getByText("No")).toBeInTheDocument();
    expect(screen.getByText(/Allow location for Cardvert/)).toBeInTheDocument();
    for (const label of [
      "The screen can stay on",
      "Trips can be saved on this phone",
      "You're signed in",
    ]) {
      expect(within(row(label)).getByText("Yes")).toBeInTheDocument();
    }
    const answers = screen.getAllByText(/^(Yes|No)$/).map((answer) => answer.textContent);
    expect(answers).toEqual([...answers].sort());
    expect(answers[0]).toBe("No");
    expect(screen.getByRole("button", { name: "Check again" })).toBeInTheDocument();
  });

  it("copies every plain result, checked or not, and says when copying fails", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    render(<PhoneCheck />);

    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Copy result" })));
    expect(writeText).toHaveBeenCalledWith(
      expect.stringContaining("Cardvert is on your home screen: No"),
    );
    expect(writeText).toHaveBeenCalledWith(
      expect.stringContaining("Location is allowed: Not checked yet"),
    );
    expect(writeText.mock.calls[0]?.[0]).not.toMatch(/contractVersion|r14-a|latitude|longitude/);
    expect(screen.getByRole("status")).toHaveTextContent(
      "Copied. Paste it into your message to Terrax Media.",
    );

    Object.defineProperty(navigator, "clipboard", { configurable: true, value: undefined });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Copy result" })));
    expect(screen.getByRole("status")).toHaveTextContent(
      "Couldn't copy. Take a screenshot and send it instead.",
    );
  });

  it("always shows the plain Phone check", () => {
    render(DriverCapabilityPage());
    expect(screen.getByRole("heading", { name: "Phone settings check" })).toBeInTheDocument();
    expect(screen.queryByTestId("capability-location")).not.toBeInTheDocument();
  });
});
