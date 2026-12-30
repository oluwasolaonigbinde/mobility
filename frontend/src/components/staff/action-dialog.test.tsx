import { act, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, beforeEach, expect, it, vi } from "vitest";

const router = vi.hoisted(() => ({ push: vi.fn(), refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));

import { ActionBar } from "./action-bar";
import { ActionDialog, DialogField, MoreMenu } from "./action-dialog";
import { ToastProvider } from "./toast";

beforeAll(() => {
  const proto = HTMLDialogElement.prototype;
  proto.showModal ??= function (this: HTMLDialogElement) {
    this.setAttribute("open", "");
  };
  proto.close = function (this: HTMLDialogElement) {
    if (!this.hasAttribute("open")) return;
    this.removeAttribute("open");
    this.dispatchEvent(new Event("close"));
  };
});
beforeEach(() => vi.clearAllMocks());

function dialog(action = vi.fn(), next?: string) {
  render(
    <ToastProvider>
      <ActionDialog
        label="Suspend"
        title="Suspend Ada?"
        confirmLabel="Suspend"
        action={action}
        hidden={{ driver_id: "d1" }}
        next={next}
      >
        <DialogField label="Reason" hint="The driver sees this">
          <input name="reason" />
        </DialogField>
      </ActionDialog>
    </ToastProvider>,
  );
  return action;
}

it("names a field by its label alone and posts the hidden values with it", async () => {
  const action = dialog(vi.fn(async () => ({ done: "Driver suspended" })));
  await userEvent.click(screen.getByRole("button", { name: "Suspend" }));
  const box = within(screen.getByRole("dialog", { name: "Suspend Ada?" }));
  await userEvent.type(box.getByRole("textbox", { name: "Reason" }), "Fake plate");
  await userEvent.click(box.getByRole("button", { name: "Suspend" }));
  const form = action.mock.calls[0]![0] as FormData;
  expect(Object.fromEntries(form)).toEqual({ reason: "Fake plate", driver_id: "d1" });
  expect(await screen.findByText("Driver suspended")).toBeInTheDocument();
  expect(router.refresh).toHaveBeenCalled();
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("offers the result's link in the confirmation, named as the action named it", async () => {
  dialog(
    vi.fn(async () => ({
      done: "Marula Foods added · invite sent",
      link: { href: "/admin/companies/o1", label: "Open company" },
    })),
  );
  await userEvent.click(screen.getByRole("button", { name: "Suspend" }));
  await userEvent.click(
    within(screen.getByRole("dialog")).getByRole("button", { name: "Suspend" }),
  );
  const toast = within(screen.getByRole("status"));
  expect(await toast.findByText("Marula Foods added · invite sent")).toBeVisible();
  expect(toast.getByRole("link", { name: "Open company" })).toHaveAttribute(
    "href",
    "/admin/companies/o1",
  );
});

it("keeps a refusal in the dialog in plain words", async () => {
  dialog(vi.fn(async () => ({ error: "This driver isn't approved yet." })));
  await userEvent.click(screen.getByRole("button", { name: "Suspend" }));
  const box = within(screen.getByRole("dialog"));
  await userEvent.click(box.getByRole("button", { name: "Suspend" }));
  expect(await box.findByRole("alert")).toHaveTextContent("This driver isn't approved yet.");
  expect(router.refresh).not.toHaveBeenCalled();
});

it("offers only Close after a refusal that trying again cannot change", async () => {
  dialog(
    vi.fn(async () => ({ error: "Payments aren't connected, so nothing was sent.", final: true })),
  );
  await userEvent.click(screen.getByRole("button", { name: "Suspend" }));
  const box = within(screen.getByRole("dialog"));
  await userEvent.click(box.getByRole("button", { name: "Suspend" }));
  expect(await box.findByRole("alert")).toHaveTextContent(
    "Payments aren't connected, so nothing was sent.",
  );
  expect(box.queryByRole("button", { name: "Suspend" })).toBeNull();
  await userEvent.click(box.getAllByRole("button", { name: "Close" })[0]!);
  expect(screen.queryByRole("dialog")).toBeNull();
  // Opened again, it offers the action afresh.
  await userEvent.click(screen.getByRole("button", { name: "Suspend" }));
  expect(within(screen.getByRole("dialog")).getByRole("button", { name: "Suspend" })).toBeVisible();
});

it("turns a failed request into a retry message", async () => {
  dialog(
    vi.fn(async () => {
      throw new Error("offline");
    }),
  );
  await userEvent.click(screen.getByRole("button", { name: "Suspend" }));
  await userEvent.click(
    within(screen.getByRole("dialog")).getByRole("button", { name: "Suspend" }),
  );
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "We couldn't confirm this was saved. Refresh the page to check before trying again.",
  );
});

it("opens the next item when the action names one", async () => {
  dialog(vi.fn(async () => ({ done: "Approved", next: "/admin/compliance/cars/v2" })));
  await userEvent.click(screen.getByRole("button", { name: "Suspend" }));
  await userEvent.click(
    within(screen.getByRole("dialog")).getByRole("button", { name: "Suspend" }),
  );
  await vi.waitFor(() => expect(router.push).toHaveBeenCalledWith("/admin/compliance/cars/v2"));
});

it("opens a More item's dialog and follows a More link", async () => {
  const action = vi.fn(async () => ({ done: "Restored" }));
  render(
    <MoreMenu
      items={[
        { kind: "link", label: "Find cars", href: "/admin/campaigns/c1?tab=cars&find=1" },
        {
          kind: "dialog",
          label: "Restore",
          title: "Restore Ada?",
          confirmLabel: "Restore",
          action,
        },
      ]}
    />,
  );
  // The button says which menu it opens, its visible word included.
  await userEvent.click(screen.getByRole("button", { name: "More actions" }));
  expect(screen.getByRole("menu", { name: "More actions" })).toBeVisible();
  expect(screen.getByRole("menuitem", { name: "Find cars" })).toHaveAttribute(
    "href",
    "/admin/campaigns/c1?tab=cars&find=1",
  );
  await userEvent.click(screen.getByRole("menuitem", { name: "Restore" }));
  expect(screen.getByRole("dialog", { name: "Restore Ada?" })).toBeVisible();
});

it("shows nothing when More has no items", () => {
  const { container } = render(<MoreMenu items={[]} />);
  expect(container).toBeEmptyDOMElement();
});

it("names an unchosen choice by its group", async () => {
  const action = vi.fn();
  render(
    <ToastProvider>
      <ActionDialog
        label="Record in-person check"
        title="Record in-person check"
        confirmLabel="Record"
        action={action}
      >
        <fieldset>
          <legend>Result</legend>
          <label>
            <input type="radio" name="outcome" value="passed" required /> Passed
          </label>
          <label>
            <input type="radio" name="outcome" value="failed" /> Failed
          </label>
        </fieldset>
      </ActionDialog>
    </ToastProvider>,
  );
  await userEvent.click(screen.getByRole("button", { name: "Record in-person check" }));
  const box = within(screen.getByRole("dialog"));
  await userEvent.click(box.getByRole("button", { name: "Record" }));
  expect(box.getByRole("alert")).toHaveTextContent("Choose a result.");
  expect(box.getByRole("radio", { name: "Passed" })).toHaveFocus();
  expect(action).not.toHaveBeenCalled();
});

it("keeps Tab inside the dialog", async () => {
  dialog();
  await userEvent.click(screen.getByRole("button", { name: "Suspend" }));
  const box = within(screen.getByRole("dialog"));
  const reason = box.getByRole("textbox", { name: "Reason" });
  // The corner X is the last control: it can be reached, and Tab wraps after it.
  const corner = box.getByRole("button", { name: "Close" });
  corner.focus();
  fireEvent.keyDown(corner, { key: "Tab" });
  expect(reason).toHaveFocus();
  fireEvent.keyDown(reason, { key: "Tab", shiftKey: true });
  expect(corner).toHaveFocus();
});

it("closes from the X in the corner without acting, and not while the action runs", async () => {
  let finish: (value: { done: string }) => void = () => {};
  const action = dialog(vi.fn(() => new Promise<{ done: string }>((done) => (finish = done))));
  await userEvent.click(screen.getByRole("button", { name: "Suspend" }));
  let box = within(screen.getByRole("dialog"));
  await userEvent.click(box.getByRole("button", { name: "Close" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(action).not.toHaveBeenCalled();
  await userEvent.click(screen.getByRole("button", { name: "Suspend" }));
  box = within(screen.getByRole("dialog"));
  await userEvent.click(box.getByRole("button", { name: "Suspend" }));
  expect(await box.findByRole("button", { name: "Working…" })).toBeDisabled();
  expect(box.getByRole("button", { name: "Close" })).toBeDisabled();
  expect(box.getByRole("button", { name: "Cancel" })).toBeDisabled();
  finish({ done: "Driver suspended" });
  expect(await screen.findByText("Driver suspended")).toBeInTheDocument();
});

it("names the closing button when Cancel would read as the action", () => {
  const action = vi.fn();
  render(
    <ToastProvider>
      <ActionDialog
        label="Cancel campaign"
        title="Cancel Wuse?"
        confirmLabel="Cancel campaign"
        dismissLabel="Back"
        action={action}
      />
    </ToastProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Cancel campaign" }));
  const open = within(screen.getByRole("dialog", { name: "Cancel Wuse?" }));
  expect(open.queryByRole("button", { name: "Cancel" })).toBeNull();
  fireEvent.click(open.getByRole("button", { name: "Back" }));
  expect(action).not.toHaveBeenCalled();
});

it("a long form keeps what is wrong beside its buttons, where the person pressed Save", async () => {
  const action = vi.fn();
  render(
    <ToastProvider>
      <ActionDialog
        label="Edit details"
        title="Edit details"
        confirmLabel="Save"
        action={action}
        long
      >
        <DialogField label="Company name">
          <input name="name" required />
        </DialogField>
      </ActionDialog>
    </ToastProvider>,
  );
  await userEvent.click(screen.getByRole("button", { name: "Edit details" }));
  const box = screen.getByRole("dialog", { name: "Edit details" });
  expect(box).toHaveClass("staff-dialog-form");
  await userEvent.click(within(box).getByRole("button", { name: "Save" }));
  const foot = within(box).getByRole("alert").parentElement!;
  expect(foot).toHaveClass("staff-dialog-foot");
  expect(within(foot).getByRole("button", { name: "Save" })).toBeVisible();
  expect(action).not.toHaveBeenCalled();
});

it("keeps every decision out of reach from a decision until the next page is open", async () => {
  let opened: () => void = () => {};
  // Like the router's own, a transition that lasts until the next page is ready.
  router.push.mockReturnValue(new Promise<void>((resolve) => (opened = resolve)));
  const action = vi
    .fn()
    .mockResolvedValueOnce({ error: "Try again." })
    .mockResolvedValueOnce({ done: "Approved" });
  render(
    <ToastProvider>
      <ActionBar>
        <ActionDialog label="Ask for changes" title="Ask?" confirmLabel="Send" action={vi.fn()} />
        <ActionDialog
          label="Approve"
          title="Approve Ada?"
          confirmLabel="Yes, approve"
          action={action}
          next="/admin/compliance/next"
        />
      </ActionBar>
    </ToastProvider>,
  );
  const bar = within(screen.getByRole("region", { name: "Decision" }));
  const buttons = () => [
    bar.getByRole("button", { name: "Ask for changes" }),
    bar.getByRole("button", { name: "Approve" }),
  ];
  await userEvent.click(bar.getByRole("button", { name: "Approve" }));
  await userEvent.click(screen.getByRole("button", { name: "Yes, approve" }));
  // A refusal decides nothing: both stay.
  expect(await screen.findByRole("alert")).toHaveTextContent("Try again.");
  for (const button of buttons()) expect(button).toBeEnabled();
  await userEvent.click(screen.getByRole("button", { name: "Yes, approve" }));
  expect(await screen.findByText("Approved")).toBeInTheDocument();
  expect(router.push).toHaveBeenCalledWith("/admin/compliance/next");
  for (const button of buttons()) expect(button).toBeDisabled();
  await act(async () => opened());
  for (const button of buttons()) expect(button).toBeEnabled();
});
