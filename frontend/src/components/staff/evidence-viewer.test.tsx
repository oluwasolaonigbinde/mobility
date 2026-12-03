import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { EvidenceTiles, type EvidenceItem } from "./evidence-viewer";

const front: EvidenceItem = { key: "front", label: "Front", state: "ready", url: "blob:front" };
const back: EvidenceItem = { key: "back", label: "Back", state: "ready", url: "blob:back" };
const side: EvidenceItem = { key: "side", label: "Side", state: "ready", url: "blob:side" };

function stageImage(dialog: HTMLElement) {
  return within(dialog).getByRole("img");
}

describe("EvidenceTiles", () => {
  it("shows each state: a PDF link, an image button, a skeleton, a failure and a hidden file", async () => {
    const onRetry = vi.fn();
    const { container } = render(
      <EvidenceTiles
        label="Documents"
        onRetry={onRetry}
        items={[
          { key: "pdf", label: "Licence", state: "ready", url: "blob:pdf", isPdf: true },
          { ...front, note: "Expires 14 Mar 2029", field: <input aria-label="Expiry date" /> },
          { key: "loading", label: "Insurance", state: "loading" },
          { key: "error", label: "Road worthiness", state: "error" },
          { key: "hidden", label: "Proof of address", state: "hidden" },
        ]}
      />,
    );
    const list = screen.getByRole("list", { name: "Documents" });
    expect(screen.getByRole("link", { name: /Open PDF/ })).toHaveAttribute("href", "blob:pdf");
    expect(screen.getByRole("link", { name: /Licence/ })).toHaveAttribute("target", "_blank");
    expect(within(list).getByRole("button", { name: "Open Front" })).toBeVisible();
    expect(screen.getByText("Expires 14 Mar 2029")).toBeVisible();
    expect(screen.getByRole("textbox", { name: "Expiry date" })).toBeVisible();
    expect(container.querySelector('[data-state="loading"] .staff-skeleton')).not.toBeNull();
    expect(screen.getByText("Proof of address")).toBeVisible();
    expect(screen.getByText(/Couldn.t load/)).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(onRetry).toHaveBeenCalledWith("error");
  });

  it("offers no Try again without a retry handler and no caption at full size", () => {
    render(
      <EvidenceTiles
        label="Photo"
        size="full"
        items={[
          { key: "error", label: "Odometer", state: "error" },
          { ...front, note: "Taken today" },
        ]}
      />,
    );
    expect(screen.getByText(/Couldn.t load/)).toBeVisible();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    expect(screen.queryByText("Odometer")).toBeNull();
    expect(screen.queryByText("Taken today")).toBeNull();
    expect(screen.getByRole("list", { name: "Photo" })).toHaveAttribute("data-size", "full");
  });

  it("reports an image the browser could not draw", () => {
    const onUnreadable = vi.fn();
    const { container } = render(
      <EvidenceTiles label="Photos" items={[front]} onUnreadable={onUnreadable} />,
    );
    fireEvent.error(container.querySelector("img")!);
    expect(onUnreadable).toHaveBeenCalledWith("front");
  });

  it("opens one image with zoom, fit and rotate but no previous or next", async () => {
    render(<EvidenceTiles label="Photos" items={[front]} />);
    await userEvent.click(screen.getByRole("button", { name: "Open Front" }));
    const dialog = screen.getByRole("dialog", { name: "Front" });
    expect(within(dialog).queryByRole("button", { name: "Next" })).toBeNull();
    expect(within(dialog).queryByText(/of 1/)).toBeNull();
    const image = stageImage(dialog);
    expect(image).toHaveAttribute("src", "blob:front");
    expect(image).toHaveAccessibleName("Front");

    await userEvent.click(within(dialog).getByRole("button", { name: "Zoom in" }));
    expect(image.style.transform).toBe("scale(1.25) rotate(0deg)");
    expect(within(dialog).getByRole("button", { name: "Fit to screen" })).toHaveTextContent("125%");
    await userEvent.click(within(dialog).getByRole("button", { name: "Rotate" }));
    expect(image.style.transform).toBe("scale(1.25) rotate(90deg)");
    await userEvent.click(within(dialog).getByRole("button", { name: "Fit to screen" }));
    expect(image.style.transform).toBe("scale(1) rotate(90deg)");

    for (let step = 0; step < 4; step += 1)
      await userEvent.click(within(dialog).getByRole("button", { name: "Zoom out" }));
    expect(within(dialog).getByRole("button", { name: "Fit to screen" })).toHaveTextContent("50%");

    // The arrow keys do nothing with a single image; + and - still zoom.
    fireEvent.keyDown(dialog, { key: "ArrowRight" });
    expect(dialog).toHaveAccessibleName("Front");
    fireEvent.keyDown(dialog, { key: "=" });
    expect(within(dialog).getByRole("button", { name: "Fit to screen" })).toHaveTextContent("75%");
  });

  it("caps zoom at 400% and steps through images by button and keyboard, resetting the view", async () => {
    render(
      <EvidenceTiles
        label="Photos"
        items={[
          front,
          { key: "pdf", label: "Licence", state: "ready", url: "blob:pdf", isPdf: true },
          back,
          side,
        ]}
      />,
    );
    await userEvent.click(screen.getByRole("button", { name: "Open Back" }));
    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveAccessibleName("Back");
    expect(within(dialog).getByText("2 of 3")).toBeVisible();

    for (let step = 0; step < 14; step += 1) fireEvent.keyDown(dialog, { key: "+" });
    expect(within(dialog).getByRole("button", { name: "Fit to screen" })).toHaveTextContent("400%");
    fireEvent.keyDown(dialog, { key: "-" });
    expect(within(dialog).getByRole("button", { name: "Fit to screen" })).toHaveTextContent("375%");

    await userEvent.click(within(dialog).getByRole("button", { name: "Next" }));
    expect(dialog).toHaveAccessibleName("Side");
    expect(within(dialog).getByText("3 of 3")).toBeVisible();
    expect(stageImage(dialog).style.transform).toBe("scale(1) rotate(0deg)");

    fireEvent.keyDown(dialog, { key: "ArrowRight" });
    expect(dialog).toHaveAccessibleName("Front");
    fireEvent.keyDown(dialog, { key: "ArrowLeft" });
    expect(dialog).toHaveAccessibleName("Side");
    await userEvent.click(within(dialog).getByRole("button", { name: "Previous" }));
    expect(dialog).toHaveAccessibleName("Back");

    // Other keys are left to the browser.
    const other = fireEvent.keyDown(dialog, { key: "a" });
    expect(other).toBe(true);
  });

  it("closes the viewer when the dialog closes", async () => {
    render(<EvidenceTiles label="Photos" items={[front, back]} />);
    await userEvent.click(screen.getByRole("button", { name: "Open Front" }));
    fireEvent(screen.getByRole("dialog"), new Event("close"));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("button", { name: "Open Back" })).toBeVisible();
  });
});
