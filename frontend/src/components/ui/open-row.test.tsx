import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { openRow } from "./open-row";

const opened = vi.fn((event: React.MouseEvent) => event.preventDefault());

function List() {
  return (
    <main onClick={openRow} onAuxClick={openRow}>
      <table>
        <tbody>
          <tr>
            <td>
              <input type="checkbox" aria-label="Choose Ada" />
            </td>
            <td>
              <a className="staff-row-link" href="/ada" onClick={opened}>
                Ada
              </a>
            </td>
            <td>Lagos</td>
            <td>
              <span>The bank returned it</span>
              <details>
                <summary>14 trips</summary>
                <p>Mon 7 Dec</p>
              </details>
            </td>
            <td>
              <button type="button">Pay</button> <span>due</span>
            </td>
          </tr>
          <tr>
            <td>No link here</td>
          </tr>
          <tr>
            <td>
              <button type="button" className="staff-row-link" onClick={opened}>
                Bola
              </button>
              <dialog>
                <button type="button">Close</button>
              </dialog>
              <span>Driver</span>
            </td>
            <td>Kano</td>
          </tr>
        </tbody>
      </table>
      <ul>
        <li>
          <a data-row-link href="/job" onClick={opened}>
            Job
          </a>
          <p>Abuja</p>
        </li>
      </ul>
    </main>
  );
}

beforeEach(() => {
  opened.mockClear();
});

it("opens a row's own link from anywhere on the row, with the keys held", () => {
  render(<List />);
  fireEvent.click(screen.getByText("Lagos"), { ctrlKey: true });
  expect(opened).toHaveBeenCalledOnce();
  expect(opened.mock.calls[0]![0]).toMatchObject({ ctrlKey: true });
  fireEvent.click(screen.getByText("Abuja"));
  expect(opened).toHaveBeenCalledTimes(2);
});

it("opens the pop-up a row's name opens, also from the name's own cell", () => {
  render(<List />);
  fireEvent.click(screen.getByText("Kano"));
  fireEvent.click(screen.getByText("Driver"));
  expect(opened).toHaveBeenCalledTimes(2);
  // The name itself opens it once, what the pop-up holds never, the middle button not at all.
  fireEvent.click(screen.getByRole("button", { name: "Bola" }));
  expect(opened).toHaveBeenCalledTimes(3);
  fireEvent.click(screen.getByText("Close"));
  fireEvent(screen.getByText("Kano"), new MouseEvent("auxclick", { bubbles: true, button: 1 }));
  expect(opened).toHaveBeenCalledTimes(3);
});

it("opens the row from beside a fold-out, but not from the fold-out itself", () => {
  render(<List />);
  fireEvent.click(screen.getByText("14 trips"));
  fireEvent.click(screen.getByText("Mon 7 Dec"));
  expect(opened).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("The bank returned it"));
  expect(opened).toHaveBeenCalledOnce();
});

it("follows the link once when the link itself is clicked", () => {
  render(<List />);
  fireEvent.click(screen.getByRole("link", { name: "Ada" }));
  expect(opened).toHaveBeenCalledOnce();
});

it("leaves the row's own controls, the cells that hold them and a row with no link alone", () => {
  render(<List />);
  const box = screen.getByRole("checkbox");
  fireEvent.click(box);
  expect(box).toBeChecked();
  fireEvent.click(screen.getByRole("button", { name: "Pay" }));
  // A near miss beside a button must not open the row.
  fireEvent.click(screen.getByText("due"));
  fireEvent.click(screen.getByText("No link here"));
  fireEvent(screen.getByText("Lagos"), new MouseEvent("auxclick", { bubbles: true, button: 2 }));
  expect(opened).not.toHaveBeenCalled();
});

it("opens a new tab with the middle button, as the link does", () => {
  render(<List />);
  fireEvent(screen.getByText("Lagos"), new MouseEvent("auxclick", { bubbles: true, button: 1 }));
  expect(opened).toHaveBeenCalledOnce();
  expect(opened.mock.calls[0]![0]).toMatchObject({ ctrlKey: true });
});

it("opens nothing while text is being selected", () => {
  render(<List />);
  const selection = vi
    .spyOn(window, "getSelection")
    .mockReturnValue({ toString: () => "Lagos" } as Selection);
  fireEvent.click(screen.getByText("Lagos"));
  expect(opened).not.toHaveBeenCalled();
  selection.mockRestore();
});
