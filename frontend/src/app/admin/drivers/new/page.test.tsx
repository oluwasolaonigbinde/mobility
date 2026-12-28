import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  caps: [] as string[],
  add: vi.fn(),
  push: vi.fn(),
  toast: vi.fn(),
}));
vi.mock("@/lib/staff/access", () => ({
  requireStaff: async () => ({
    can: (cap: string) => mocks.caps.includes(cap),
    departments: ["operations"],
    workspaces: [{ id: "finance", home: "/admin/finance", label: "Finance" }],
  }),
}));
vi.mock("../../fleet-actions", () => ({ addDriverAction: mocks.add }));
vi.mock("@/components/staff/toast", () => ({ useToast: () => mocks.toast }));
vi.mock("next/navigation", async (original) => ({
  ...(await original<typeof import("next/navigation")>()),
  useRouter: () => ({ push: mocks.push, refresh: vi.fn() }),
}));

import AddDriverPage from "./page";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.caps = ["drivers.manage"];
});

it("is one short form: name, email, phone and city, with no password and no tabs", async () => {
  render(await AddDriverPage());
  expect(screen.getByRole("heading", { name: "Add driver" })).toBeVisible();
  expect(screen.getByLabelText("Full name")).toBeRequired();
  expect(screen.getByLabelText("Email")).toBeRequired();
  expect(screen.getByLabelText("Phone (optional)")).not.toBeRequired();
  expect(screen.getByRole("group", { name: "Usual areas" })).toBeVisible();
  expect(screen.queryByLabelText(/password/i)).toBeNull();
  expect(screen.queryByLabelText("Licence number")).toBeNull();
  expect(screen.queryByRole("link", { name: "Has a login" })).toBeNull();
  expect(screen.getByRole("navigation", { name: "Back" })).toHaveTextContent(/^Drivers$/);
});

it("lands on the new driver with a short confirmation", async () => {
  mocks.add.mockResolvedValue({
    done: "Application link sent to ada@example.com",
    next: "/admin/drivers/d9",
  });
  render(await AddDriverPage());
  fireEvent.change(screen.getByLabelText("Full name"), { target: { value: "Ada Obi" } });
  fireEvent.change(screen.getByLabelText("Email"), { target: { value: "ada@example.com" } });
  fireEvent.click(screen.getByRole("checkbox", { name: "Wuse II" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "Kubwa" }));
  fireEvent.click(screen.getByRole("button", { name: "Add driver" }));
  await waitFor(() => expect(mocks.push).toHaveBeenCalledWith("/admin/drivers/d9"));
  expect(mocks.toast).toHaveBeenCalledWith("Application link sent to ada@example.com");
  const sent = mocks.add.mock.calls[0]![0] as FormData;
  expect(sent.get("email")).toBe("ada@example.com");
  expect(sent.getAll("usual_areas")).toEqual(["kubwa", "wuse_ii"]);
});

it("shows a refusal in the form and stays", async () => {
  mocks.add.mockResolvedValue({ error: "That email already has a login." });
  render(await AddDriverPage());
  fireEvent.change(screen.getByLabelText("Full name"), { target: { value: "Ada Obi" } });
  fireEvent.change(screen.getByLabelText("Email"), { target: { value: "ada@example.com" } });
  fireEvent.click(screen.getByRole("checkbox", { name: "Wuse II" }));
  fireEvent.click(screen.getByRole("button", { name: "Add driver" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("That email already has a login.");
  expect(mocks.push).not.toHaveBeenCalled();
});

it("names each field left out under it and moves there, before anything is sent", async () => {
  render(await AddDriverPage());
  const add = () => fireEvent.click(screen.getByRole("button", { name: "Add driver" }));
  add();
  expect(screen.getByRole("alert")).toHaveTextContent("Enter a full name.");
  expect(screen.getByLabelText("Full name")).toHaveFocus();
  fireEvent.change(screen.getByLabelText("Full name"), { target: { value: "Ada Obi" } });
  add();
  expect(screen.getByRole("alert")).toHaveTextContent("Enter an email.");
  expect(screen.getByLabelText("Email")).toHaveFocus();
  fireEvent.change(screen.getByLabelText("Email"), { target: { value: "ada@example.com" } });
  add();
  const areas = within(screen.getByRole("group", { name: "Usual areas" }));
  expect(areas.getByRole("alert")).toHaveTextContent("Choose at least one area.");
  expect(areas.getAllByRole("checkbox")[0]).toHaveFocus();
  // What was typed stays while the messages come and go.
  expect(screen.getByLabelText("Full name")).toHaveValue("Ada Obi");
  expect(screen.getByLabelText("Email")).toHaveValue("ada@example.com");
  expect(mocks.add).not.toHaveBeenCalled();
});

it("shows whose page it is to a login that cannot add drivers, and no form", async () => {
  mocks.caps = [];
  render(await AddDriverPage());
  expect(screen.getByRole("heading", { name: "This belongs to Operations" })).toBeVisible();
  expect(screen.getByRole("link", { name: /Go to Finance/ })).toHaveAttribute(
    "href",
    "/admin/finance",
  );
  expect(screen.queryByRole("button", { name: "Add driver" })).toBeNull();
  expect(screen.queryByLabelText("Full name")).toBeNull();
});
