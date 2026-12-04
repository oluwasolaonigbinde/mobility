import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { InfoDialog } from "./info-dialog";

const proto = HTMLDialogElement.prototype as Partial<HTMLDialogElement>;
const original = { showModal: proto.showModal, close: proto.close };

afterEach(() => {
  proto.showModal = original.showModal;
  proto.close = original.close;
  vi.restoreAllMocks();
});

function view(print?: boolean) {
  render(
    <InfoDialog label="Open invoice" title="TXM-2026-000010" print={print}>
      <p>Invoice body</p>
    </InfoDialog>,
  );
  return screen.getByRole("button", { name: "Open invoice" });
}

describe("InfoDialog", () => {
  it("mounts its content only while open, and closes with Close", () => {
    proto.showModal = function (this: HTMLDialogElement) {
      this.setAttribute("open", "");
    };
    proto.close = function (this: HTMLDialogElement) {
      this.removeAttribute("open");
      this.dispatchEvent(new Event("close"));
    };
    const button = view();
    expect(screen.queryByText("Invoice body")).toBeNull();
    fireEvent.click(button);
    const dialog = screen.getByRole("dialog", { name: "TXM-2026-000010" });
    expect(dialog).toHaveAttribute("open");
    expect(screen.getByText("Invoice body")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Print or save as PDF" })).toBeNull();
    // A second click while open changes nothing.
    fireEvent.click(button);
    // The Close button at the foot, and the X in the corner, which closes it too.
    const [, corner] = screen.getAllByRole("button", { name: "Close" });
    expect(corner).toHaveClass("dialog-close");
    fireEvent.click(corner!);
    expect(dialog).not.toHaveAttribute("open");
    expect(screen.queryByText("Invoice body")).toBeNull();
  });

  it("opens and closes without the dialog API, and prints when asked", () => {
    proto.showModal = undefined;
    proto.close = undefined;
    const print = vi.spyOn(window, "print").mockImplementation(() => undefined);
    fireEvent.click(view(true));
    const dialog = screen.getByRole("dialog", { name: "TXM-2026-000010" });
    expect(dialog).toHaveAttribute("open");
    fireEvent.click(screen.getByRole("button", { name: "Print or save as PDF" }));
    expect(print).toHaveBeenCalledOnce();
    fireEvent.click(screen.getAllByRole("button", { name: "Close" })[0]!);
    expect(dialog).not.toHaveAttribute("open");
  });
});
