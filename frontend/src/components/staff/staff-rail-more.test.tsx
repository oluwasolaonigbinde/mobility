import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { act } from "react";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
const nav = vi.hoisted(() => ({ pathname: "/admin" }));
vi.mock("next/navigation", () => ({ usePathname: () => nav.pathname }));
vi.mock("@/components/driver/logout-button", () => ({
  SessionLogoutButton: ({ label }: { label: string }) => <button type="button">{label}</button>,
}));
vi.mock("@/components/auth/change-password-form", () => ({
  ChangePasswordForm: () => <p>Password form</p>,
}));
import { StaffFrame, type StaffRailProps } from "./staff-rail";
import type { WorkspaceId } from "@/lib/staff/workspaces";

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
beforeEach(() => {
  nav.pathname = "/admin";
  document.cookie = "staff_workspace=; path=/admin; max-age=0";
  document.cookie = "staff_workspace=; max-age=0";
});

const ALL: WorkspaceId[] = [
  "overview",
  "operations",
  "compliance",
  "finance",
  "customer_service",
  "administration",
];

async function frame(rail: Partial<StaffRailProps> = {}) {
  const props: StaffRailProps = {
    name: "Efe Okoro",
    departments: ["super_admin"],
    workspaceIds: ALL,
    counts: Promise.resolve({ quotes: 2, to_pay: 1, people: 4 }),
    ...rail,
  };
  await act(async () => {
    render(
      <StaffFrame rail={props} search={<p>Search</p>} notices={<p>Notices</p>} today={<p>Today</p>}>
        <h1>Page</h1>
      </StaffFrame>,
    );
  });
  return within(screen.getByRole("complementary", { name: "Workspace" }));
}

afterEach(() => vi.unstubAllGlobals());

it("shows one initial for a one-word name and lists every department", async () => {
  nav.pathname = "/admin/finance/payouts";
  const rail = await frame({
    name: "Efe",
    departments: ["finance", "compliance"],
    workspaceIds: ["compliance", "finance"],
  });
  const account = rail.getByRole("button", { name: /Efe/ });
  expect(account.querySelector(".staff-avatar")).toHaveTextContent(/^E$/);
  expect(account).toHaveTextContent("Finance, Compliance");
});

it("counts what waits in each other workspace on the switcher, and nothing at zero", async () => {
  nav.pathname = "/admin/finance/payouts";
  const user = userEvent.setup();
  const rail = await frame({
    departments: ["finance", "compliance"],
    workspaceIds: ["compliance", "finance"],
    counts: Promise.resolve({ people: 4, quotes: 0, to_pay: 0 }),
  });
  await user.click(rail.getByRole("button", { name: /Workspace:/ }));
  const options = within(rail.getByRole("menu", { name: "Workspaces" }));
  expect(
    within(options.getByRole("menuitem", { name: /Compliance/ })).getByLabelText("4 waiting"),
  ).toBeVisible();
  expect(
    within(options.getByRole("menuitem", { name: /Finance/ })).queryByLabelText(/waiting/),
  ).toBeNull();
});

it("closes the phone drawer when the screen becomes wide enough for the rail", async () => {
  let resize: () => void = () => undefined;
  const wide = {
    matches: false,
    addEventListener: (_: string, listener: () => void) => {
      resize = listener;
    },
    removeEventListener: vi.fn(),
  };
  vi.stubGlobal("matchMedia", () => wide);
  const user = userEvent.setup();
  await frame();
  await user.click(screen.getByRole("button", { name: "Open menu" }));
  const drawer = document.getElementById("staff-drawer")!;
  resize();
  expect(drawer).toHaveAttribute("open");
  wide.matches = true;
  resize();
  expect(drawer).not.toHaveAttribute("open");
});

it("closes the drawer from its backdrop but not from a click inside it", async () => {
  const user = userEvent.setup();
  await frame();
  await user.click(screen.getByRole("button", { name: "Open menu" }));
  const drawer = document.getElementById("staff-drawer")!;
  fireEvent.click(within(drawer).getByRole("navigation", { name: "Staff menu" }));
  expect(drawer).toHaveAttribute("open");
  fireEvent.click(drawer);
  expect(drawer).not.toHaveAttribute("open");
});

it("opens change password from the drawer, closing the drawer, and returns focus to the menu button", async () => {
  const user = userEvent.setup();
  await frame();
  const trigger = screen.getByRole("button", { name: "Open menu" });
  await user.click(trigger);
  const drawer = document.getElementById("staff-drawer")!;
  await user.click(within(drawer).getByRole("button", { name: /Efe Okoro/ }));
  await user.click(within(drawer).getByRole("menuitem", { name: "Change password" }));
  expect(drawer).not.toHaveAttribute("open");
  const dialog = screen.getByRole("dialog", { name: "Change password" });
  // Its backdrop closes it, as Close does.
  fireEvent.click(within(dialog).getByText("Password form"));
  expect(screen.getByRole("dialog", { name: "Change password" })).toBeVisible();
  fireEvent.click(dialog);
  expect(screen.queryByRole("dialog", { name: "Change password" })).toBeNull();
  expect(trigger).toHaveFocus();
});
