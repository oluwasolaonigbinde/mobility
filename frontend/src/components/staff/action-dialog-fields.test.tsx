import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const router = vi.hoisted(() => ({ push: vi.fn(), refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));

import { ActionDialog, DialogField } from "./action-dialog";
import { ToastProvider } from "./toast";

const proto = HTMLDialogElement.prototype;
const original = { showModal: proto.showModal, close: proto.close };

beforeEach(() => vi.clearAllMocks());
afterEach(() => {
  proto.showModal = original.showModal;
  proto.close = original.close;
});

function open(children: React.ReactNode, action = vi.fn(async () => ({}))) {
  render(
    <ToastProvider>
      <ActionDialog label="Record" title="Record it?" confirmLabel="Save" action={action}>
        {children}
      </ActionDialog>
    </ToastProvider>,
  );
  return action;
}

it("asks to check a field the browser refuses, by its label or as this field", async () => {
  const action = open(
    <>
      <DialogField label="Amount">
        <input name="amount" pattern="\d+" defaultValue="" />
      </DialogField>
      <input name="email" type="email" aria-label="Email" />
    </>,
  );
  await userEvent.click(screen.getByRole("button", { name: "Record" }));
  const box = within(screen.getByRole("dialog", { name: "Record it?" }));
  await userEvent.type(box.getByRole("textbox", { name: "Amount" }), "ten");
  await userEvent.click(box.getByRole("button", { name: "Save" }));
  expect(box.getByRole("alert")).toHaveTextContent("Check the amount.");
  expect(box.getByRole("textbox", { name: "Amount" })).toHaveAttribute("aria-invalid", "true");

  await userEvent.clear(box.getByRole("textbox", { name: "Amount" }));
  await userEvent.type(box.getByRole("textbox", { name: "Amount" }), "10");
  await userEvent.type(box.getByRole("textbox", { name: "Email" }), "not-an-email");
  await userEvent.click(box.getByRole("button", { name: "Save" }));
  expect(box.getByRole("alert")).toHaveTextContent("Check this field.");
  expect(box.getByRole("textbox", { name: "Amount" })).not.toHaveAttribute("aria-invalid");
  expect(box.getByRole("textbox", { name: "Email" })).toHaveFocus();
  expect(action).not.toHaveBeenCalled();
});

it("says which dates it takes when the one chosen is too early or too late", async () => {
  open(
    <DialogField label="New last day">
      <input name="day" type="date" min="2027-01-11" max="2027-01-31" />
    </DialogField>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Record" }));
  const box = within(screen.getByRole("dialog", { name: "Record it?" }));
  for (const [day, text] of [
    ["2027-01-10", "Choose 11 Jan 2027 or later."],
    ["2027-02-01", "Choose 31 Jan 2027 or earlier."],
  ] as const) {
    fireEvent.change(box.getByLabelText("New last day"), { target: { value: day } });
    fireEvent.click(box.getByRole("button", { name: "Save" }));
    expect(box.getByRole("alert")).toHaveTextContent(text);
  }
});

it("asks to choose an empty list and to enter an unlabelled required field", async () => {
  open(
    <>
      <DialogField label="Outcome">
        <select name="outcome" required defaultValue="">
          <option value="">Pick one</option>
          <option value="paid">Paid</option>
        </select>
      </DialogField>
      <textarea name="note" required aria-label="Note" />
    </>,
  );
  await userEvent.click(screen.getByRole("button", { name: "Record" }));
  const box = within(screen.getByRole("dialog"));
  await userEvent.click(box.getByRole("button", { name: "Save" }));
  expect(box.getByRole("alert")).toHaveTextContent("Choose an outcome.");
  await userEvent.selectOptions(box.getByRole("combobox", { name: "Outcome" }), "paid");
  await userEvent.click(box.getByRole("button", { name: "Save" }));
  expect(box.getByRole("alert")).toHaveTextContent("Enter this field.");
});

it("keeps the dialog open on Escape while saving, and lets it close once done", async () => {
  let finish: (value: object) => void = () => undefined;
  open(
    null,
    vi.fn(
      () =>
        new Promise<object>((resolve) => {
          finish = resolve;
        }),
    ),
  );
  await userEvent.click(screen.getByRole("button", { name: "Record" }));
  const dialog = screen.getByRole("dialog");
  await userEvent.click(within(dialog).getByRole("button", { name: "Save" }));
  expect(within(dialog).getByRole("button", { name: "Working…" })).toBeDisabled();
  const cancel = new Event("cancel", { cancelable: true });
  fireEvent(dialog, cancel);
  expect(cancel.defaultPrevented).toBe(true);
  finish({ error: "Refused." });
  expect(await within(dialog).findByRole("alert")).toHaveTextContent("Refused.");
  // The refusal shows a moment before the dialog can be used again.
  await waitFor(() => expect(within(dialog).getByRole("button", { name: "Save" })).toBeEnabled());
  const later = new Event("cancel", { cancelable: true });
  fireEvent(dialog, later);
  expect(later.defaultPrevented).toBe(false);
});

it("opens and closes by its open attribute where the browser has no modal dialog", async () => {
  // @ts-expect-error -- an older browser without the dialog methods
  proto.showModal = undefined;
  // @ts-expect-error -- an older browser without the dialog methods
  proto.close = undefined;
  open(
    null,
    vi.fn(async () => ({ done: "Saved" })),
  );
  await userEvent.click(screen.getByRole("button", { name: "Record" }));
  const dialog = screen.getByRole("dialog");
  expect(dialog).toHaveAttribute("open");
  await userEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
  expect(dialog).not.toHaveAttribute("open");
  await userEvent.click(screen.getByRole("button", { name: "Record" }));
  await userEvent.click(within(dialog).getByRole("button", { name: "Save" }));
  expect(await screen.findByText("Saved")).toBeVisible();
  expect(dialog).not.toHaveAttribute("open");
  expect(router.refresh).toHaveBeenCalled();
});

it("quotes a field named by a question, and drops the unit from any other", async () => {
  open(
    <>
      <DialogField label="What needs to change">
        <textarea name="what" required />
      </DialogField>
      <DialogField label="Driver pay limit (₦)">
        <input name="limit" required />
      </DialogField>
      <DialogField label="VAT (₦)">
        <input name="vat" required />
      </DialogField>
      <fieldset>
        <legend>Why</legend>
        <label>
          <input type="radio" name="why" value="never" required />
          Never arrived
        </label>
      </fieldset>
    </>,
  );
  await userEvent.click(screen.getByRole("button", { name: "Record" }));
  const box = within(screen.getByRole("dialog"));
  const refusal = async () => {
    await userEvent.click(box.getByRole("button", { name: "Save" }));
    return box.getByRole("alert").textContent;
  };
  expect(await refusal()).toBe("Fill in 'What needs to change'.");
  await userEvent.type(box.getByLabelText("What needs to change"), "The logo");
  expect(await refusal()).toBe("Enter a driver pay limit.");
  await userEvent.type(box.getByLabelText("Driver pay limit (₦)"), "5");
  expect(await refusal()).toBe("Enter VAT.");
  await userEvent.type(box.getByLabelText("VAT (₦)"), "5");
  expect(await refusal()).toBe("Choose an answer to 'Why'.");
});

it("asks for a date by its label, never as a thing to enter", async () => {
  open(
    <>
      <DialogField label="Offer expires">
        <input name="expires_at" type="datetime-local" required />
      </DialogField>
      <DialogField label="Received on">
        <input name="received_on" type="date" required />
      </DialogField>
    </>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Record" }));
  const box = within(screen.getByRole("dialog"));
  fireEvent.click(box.getByRole("button", { name: "Save" }));
  expect(box.getByRole("alert")).toHaveTextContent("Choose a date and time for 'Offer expires'.");
  fireEvent.change(box.getByLabelText("Offer expires"), { target: { value: "2027-01-05T10:00" } });
  fireEvent.click(box.getByRole("button", { name: "Save" }));
  expect(box.getByRole("alert")).toHaveTextContent("Choose a date for 'Received on'.");
});
