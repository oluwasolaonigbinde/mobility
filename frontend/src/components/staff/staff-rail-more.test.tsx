import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { act } from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
const nav = vi.hoisted(() => ({ pathname: "/admin", search: "" }));
vi.mock("next/navigation", () => ({
  usePathname: () => nav.pathname,
  useSearchParams: () => new URLSearchParams(nav.search ?? ""),
}));
vi.mock("@/components/driver/logout-button", () => ({
  SessionLogoutButton: ({ label }: { label: string }) => <button type="button">{label}</button>,
}));
vi.mock("@/components/auth/change-password-form", () => ({
  ChangePasswordForm: () => <p>Password form</p>,
}));
import { StaffFrame, type StaffRailProps } from "./staff-rail";
import { WORKSPACES, type WorkspaceId } from "@/lib/staff/workspaces";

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
  nav.search = "";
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

describe("one numbers rule (REQ-359 N)", () => {
  // Every kind the server counts, each with a different number so a sum shows its parts.
  const COUNTS = {
    campaigns: 1,
    changes: 2,
    jobs_to_start: 3,
    tracking_alerts: 4,
    cancellation_requests: 5,
    people: 6,
    cars: 7,
    artwork: 8,
    photos: 9,
    trips: 10,
    to_pay: 11,
    failed_payments: 12,
    payment_alerts: 13,
    bank_checks: 14,
    corrections: 15,
    quotes: 16,
    to_invoice: 17,
    to_fund: 18,
    refunds_due: 19,
    budget_paused: 20,
    changes_funding: 21,
    complaints: 22,
    disputes: 23,
    contacts: 24,
    enquiries: 25,
    invites: 26,
    system_alerts: 27,
    jobs_to_fit: 28,
    designs_to_print: 29,
    designs_not_printed: 30,
  };
  const numberOf = (link: HTMLElement) =>
    Number(link.querySelector("[aria-label$='waiting']")?.textContent ?? 0);

  it("makes each department's number the sum of its menu items' numbers, in the rail and the switcher", async () => {
    const user = userEvent.setup();
    const top = await frame({ counts: Promise.resolve(COUNTS) });
    const menu = within(top.getByRole("navigation", { name: "Staff menu" }));
    const departmentNumber = (name: RegExp) => numberOf(menu.getByRole("link", { name }));
    const totals: Record<string, number> = {};
    for (const workspace of WORKSPACES.filter((w) => !["overview"].includes(w.id))) {
      const items = workspace.items.map((item) =>
        (item.sources ?? []).reduce((sum, id) => sum + COUNTS[id as keyof typeof COUNTS], 0),
      );
      totals[workspace.id] = items.reduce((sum, value) => sum + value, 0);
      expect(departmentNumber(new RegExp(`^${workspace.label}`))).toBe(totals[workspace.id]);
    }
    // Customer Service is its Inbox plus Companies; Finance includes the funding kinds.
    expect(totals.customer_service).toBe(22 + 23 + 24 + 25 + 26);
    expect(totals.finance).toBe(11 + 12 + 13 + 14 + 15 + 16 + 17 + 18 + 19 + 20 + 21 + 30);
    cleanup();

    // Inside a department, each menu item shows its own kinds, and the switcher the sums.
    nav.pathname = "/admin/finance/payments";
    const rail = await frame({ counts: Promise.resolve(COUNTS) });
    const items = within(rail.getByRole("navigation", { name: "Staff menu" }));
    expect(numberOf(items.getByRole("link", { name: /^Advertiser payments/ }))).toBe(
      16 + 17 + 18 + 19 + 20 + 21 + 30,
    );
    expect(numberOf(items.getByRole("link", { name: /^Driver payouts/ }))).toBe(
      11 + 12 + 13 + 14 + 15,
    );
    await user.click(rail.getByRole("button", { name: /Workspace:/ }));
    const options = within(rail.getByRole("menu", { name: "Workspaces" }));
    for (const id of ["operations", "compliance", "finance", "customer_service"]) {
      const workspace = WORKSPACES.find((w) => w.id === id)!;
      expect(
        numberOf(options.getByRole("menuitem", { name: new RegExp(`^${workspace.label}`) })),
      ).toBe(totals[id]);
    }
  });

  it("shows no number at zero and a dash, not a zero, when a count cannot be read", async () => {
    const zero = await frame({ counts: Promise.resolve({}) });
    expect(
      within(zero.getByRole("navigation", { name: "Staff menu" })).queryByLabelText(/waiting/),
    ).toBeNull();
    cleanup();
    const unread = await frame({ counts: Promise.resolve({ invites: -1, complaints: 2 }) });
    expect(
      within(unread.getByRole("navigation", { name: "Staff menu" }))
        .getByRole("link", { name: /^Customer Service/ })
        .querySelector("[aria-label='Waiting count unavailable']"),
    ).not.toBeNull();
  });

  it("gives a login holding only Customer Service its two items and their sum on the switcher", async () => {
    nav.pathname = "/admin/companies";
    const rail = await frame({
      departments: ["customer_service"],
      workspaceIds: ["customer_service"],
      counts: Promise.resolve({ complaints: 2, enquiries: 1, invites: 3 }),
    });
    const menu = within(rail.getByRole("navigation", { name: "Staff menu" }));
    expect(numberOf(menu.getByRole("link", { name: /^Inbox/ }))).toBe(3);
    expect(numberOf(menu.getByRole("link", { name: /^Companies/ }))).toBe(3);
    // While companies need an invite, Companies opens exactly those companies.
    expect(menu.getByRole("link", { name: /^Companies/ })).toHaveAttribute(
      "href",
      "/admin/companies?login=needs_invite",
    );
    cleanup();

    // With none waiting, Companies opens the whole list.
    const none = await frame({
      departments: ["customer_service"],
      workspaceIds: ["customer_service"],
      counts: Promise.resolve({ complaints: 2, invites: 0 }),
    });
    expect(
      within(none.getByRole("navigation", { name: "Staff menu" })).getByRole("link", {
        name: /^Companies/,
      }),
    ).toHaveAttribute("href", "/admin/companies");
  });

  it("opens a shared page in the workspace its link names", async () => {
    nav.pathname = "/admin/cars";
    nav.search = "status=expired&in=compliance";
    const rail = await frame({ remembered: "operations" });
    const menu = within(rail.getByRole("navigation", { name: "Staff menu" }));
    expect(menu.getByRole("link", { name: /^Reviews/ })).toBeVisible();
    expect(menu.getByRole("link", { name: /^Cars/ })).toHaveAttribute("aria-current", "page");
  });
});
