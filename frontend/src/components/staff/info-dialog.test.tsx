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
    expect(dialog).not.toHaveClass("staff-dialog-wide");
    expect(screen.getByText("Invoice body")).toBeVisible();
    // A long invoice opens at its top, not at the first button at its foot.
    expect(screen.getByRole("heading", { name: "TXM-2026-000010" })).toHaveFocus();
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
    // Only a document takes the wide page.
    expect(dialog).toHaveClass("staff-dialog-wide");
    const printButton = screen.getByRole("button", { name: "Print or save as PDF" });
    expect(printButton).toHaveClass("staff-btn-primary");
    expect(screen.getAllByRole("button", { name: "Close" })[0]).toHaveClass("staff-btn-secondary");
    fireEvent.click(printButton);
    expect(print).toHaveBeenCalledOnce();
    fireEvent.click(screen.getAllByRole("button", { name: "Close" })[0]!);
    expect(dialog).not.toHaveAttribute("open");
  });

  it("opens with the page when its address value is set, and closing takes the value out", () => {
    proto.showModal = function (this: HTMLDialogElement) {
      this.setAttribute("open", "");
    };
    proto.close = function (this: HTMLDialogElement) {
      this.removeAttribute("open");
      this.dispatchEvent(new Event("close"));
    };
    window.history.replaceState({ __staffTrail: "t9", other: 1 }, "", "/x?tab=money&invoice=i1");
    render(
      <InfoDialog label="Open invoice" title="TXM-1" openParam="invoice">
        <p>Invoice body</p>
      </InfoDialog>,
    );
    const dialog = screen.getByRole("dialog", { name: "TXM-1" });
    expect(dialog).toHaveAttribute("open");
    expect(screen.getByText("Invoice body")).toBeVisible();
    fireEvent.click(screen.getAllByRole("button", { name: "Close" })[0]!);
    expect(dialog).not.toHaveAttribute("open");
    expect(window.location.pathname + window.location.search).toBe("/x?tab=money");
    // The entry keeps its own state: the Back trail's id is not lost.
    expect(window.history.state).toEqual({ __staffTrail: "t9", other: 1 });
    // Opened again by its button, closing leaves the address alone.
    fireEvent.click(screen.getByRole("button", { name: "Open invoice" }));
    expect(dialog).toHaveAttribute("open");
    fireEvent.click(screen.getAllByRole("button", { name: "Close" })[0]!);
    expect(window.location.search).toBe("?tab=money");
    window.history.replaceState(null, "", "/");
  });

  it("stays closed without its address value", () => {
    window.history.replaceState(null, "", "/x?tab=money");
    view();
    expect(screen.getByRole("dialog", { hidden: true })).not.toHaveAttribute("open");
    expect(screen.queryByText("Invoice body")).toBeNull();
    window.history.replaceState(null, "", "/");
  });
});
