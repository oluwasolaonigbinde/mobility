import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { act, type ReactNode } from "react";
import { renderToString } from "react-dom/server";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
const nav = vi.hoisted(() => ({ pathname: "/admin", search: "" }));
vi.mock("next/navigation", () => ({
  usePathname: () => nav.pathname,
  useSearchParams: () => new URLSearchParams(nav.search ?? ""),
}));
vi.mock("@/components/driver/logout-button", () => ({
  SessionLogoutButton: ({ label }: { label: ReactNode }) => <button type="button">{label}</button>,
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

describe("staff rail", () => {
  it("gives Super Admin six destinations with waiting counts and a skip link", async () => {
    const rail = await frame();
    const menu = within(rail.getByRole("navigation", { name: "Staff menu" }));
    expect(menu.getAllByRole("link").map((link) => link.textContent)).toEqual([
      "Overview",
      "Operations",
      "Compliance4",
      "Finance3",
      "Customer Service",
      "Administration",
    ]);
    expect(menu.getByRole("link", { name: /Overview/ })).toHaveAttribute("aria-current", "page");
    expect(menu.getByLabelText("3 waiting")).toBeVisible();
    expect(screen.getByRole("link", { name: "Skip to content" })).toHaveAttribute("href", "#main");
    expect(rail.queryByRole("button", { name: /Workspace:/ })).toBeNull();
  });

  it("opens System from the Administration number, which counts system alerts", async () => {
    const rail = await frame({ counts: Promise.resolve({ system_alerts: 2 }) });
    const menu = within(rail.getByRole("navigation", { name: "Staff menu" }));
    expect(menu.getByRole("link", { name: /Administration/ })).toHaveAttribute(
      "href",
      "/admin/administration/system",
    );
    cleanup();
    const quiet = await frame({ counts: Promise.resolve({ system_alerts: 0 }) });
    expect(
      within(quiet.getByRole("navigation", { name: "Staff menu" })).getByRole("link", {
        name: /Administration/,
      }),
    ).toHaveAttribute("href", "/admin/administration");
  });

  it("shows one department's menu without a switcher", async () => {
    nav.pathname = "/admin/finance";
    const rail = await frame({ departments: ["finance"], workspaceIds: ["finance"] });
    expect(rail.queryByRole("button", { name: /Workspace:/ })).toBeNull();
    // Plain text: the name alone, not a box that looks like the switcher.
    expect(
      rail.getByText("Finance", { selector: ".staff-switcher-name" }).parentElement,
    ).toHaveClass("staff-switcher-static");
    const menu = within(rail.getByRole("navigation", { name: "Staff menu" }));
    expect(menu.getAllByRole("link").map((link) => link.getAttribute("href"))).toEqual([
      "/admin/finance",
      "/admin/finance/payments",
      "/admin/finance/payouts",
    ]);
    expect(menu.getByRole("link", { name: /Dashboard/ })).toHaveAttribute("aria-current", "page");
    expect(menu.getByRole("link", { name: /Advertiser payments/ })).toHaveTextContent("2");
    expect(menu.getByRole("link", { name: /Driver payouts/ })).toHaveTextContent("1");
  });

  it("switches workspaces from a keyboard menu", async () => {
    nav.pathname = "/admin/finance/payouts";
    const user = userEvent.setup();
    const rail = await frame({
      departments: ["finance", "compliance"],
      workspaceIds: ["compliance", "finance"],
    });
    const switcher = rail.getByRole("button", { name: /Workspace:\s*Finance/ });
    expect(switcher).toHaveAttribute("aria-expanded", "false");
    await user.click(switcher);
    expect(switcher).toHaveAttribute("aria-expanded", "true");
    const options = rail.getByRole("menu", { name: "Workspaces" });
    expect(within(options).getByRole("menuitem", { name: /Finance/ })).toHaveFocus();
    await user.keyboard("{ArrowUp}");
    expect(within(options).getByRole("menuitem", { name: /Compliance/ })).toHaveAttribute(
      "href",
      "/admin/compliance",
    );
    expect(within(options).getByRole("menuitem", { name: /Compliance/ })).toHaveFocus();
    await user.keyboard("{Escape}");
    expect(switcher).toHaveFocus();
  });

  it("marks an unread count as unavailable rather than zero", async () => {
    nav.pathname = "/admin/finance";
    const rail = await frame({
      departments: ["finance"],
      workspaceIds: ["finance"],
      counts: Promise.resolve(undefined),
    });
    // Both counted lists say so; the Dashboard has no number of its own.
    expect(rail.getAllByLabelText("Waiting count unavailable")).toHaveLength(2);
  });

  it("says when a login has no department", async () => {
    const rail = await frame({ departments: [], workspaceIds: [] });
    expect(rail.getByText("No department")).toBeVisible();
    expect(
      within(rail.getByRole("navigation", { name: "Staff menu" })).queryAllByRole("link"),
    ).toEqual([]);
  });
});

describe("shared record pages", () => {
  const both: Partial<StaffRailProps> = {
    departments: ["operations", "compliance"],
    workspaceIds: ["operations", "compliance"],
  };
  const menuLinks = (rail: ReturnType<typeof within>) =>
    within(rail.getByRole("navigation", { name: "Staff menu" }))
      .getAllByRole("link")
      .map((link) => link.textContent);

  it("keeps a combined login in Compliance when a driver page is loaded afresh", async () => {
    nav.pathname = "/admin/drivers/d1";
    const rail = await frame({ ...both, remembered: "compliance" });
    expect(menuLinks(rail).some((text) => text?.startsWith("Reviews"))).toBe(true);
    expect(menuLinks(rail).some((text) => text?.startsWith("Dashboard"))).toBe(false);
    // The server's HTML follows the request's cookie, not a newer one in the browser,
    // so hydration draws the same workspace.
    document.cookie = "staff_workspace=operations";
    const html = renderToString(
      <StaffFrame
        rail={
          {
            name: "Efe Okoro",
            counts: Promise.resolve({}),
            ...both,
            remembered: "compliance",
          } as StaffRailProps
        }
        search={null}
        notices={null}
        today={null}
      >
        <h1>Page</h1>
      </StaffFrame>,
    );
    expect(html).toContain("Workspace: </span>Compliance<");
  });

  it("remembers the workspace in its cookie for the next full page load", async () => {
    nav.pathname = "/admin/compliance";
    // The cookie belongs to /admin pages only.
    window.history.replaceState({}, "", "/admin/compliance");
    await frame(both);
    expect(document.cookie).toContain("staff_workspace=compliance");
    document.cookie = "staff_workspace=; path=/admin; max-age=0";
    window.history.replaceState({}, "", "/");
  });

  it("opens a shared page in its owner's workspace when nothing is remembered", async () => {
    nav.pathname = "/admin/drivers/d1";
    const rail = await frame(both);
    expect(menuLinks(rail).some((text) => text?.startsWith("Dashboard"))).toBe(true);
  });
});

describe("department above the page title", () => {
  const where = () => screen.getByRole("main").querySelector(".staff-where")?.textContent;
  const both: Partial<StaffRailProps> = {
    departments: ["operations", "compliance"],
    workspaceIds: ["operations", "compliance"],
  };

  it("names the department a page belongs to, but not where the title already says it", async () => {
    nav.pathname = "/admin/customer-service";
    await frame();
    expect(where()).toBe("Customer Service");
    cleanup();
    nav.pathname = "/admin";
    await frame();
    expect(where()).toBeUndefined();
    cleanup();
    nav.pathname = "/admin/administration/system";
    await frame();
    expect(where()).toBeUndefined();
    cleanup();
    // One person's page is titled with their name, so it says where it is.
    nav.pathname = "/admin/administration/staff/u1";
    await frame();
    expect(where()).toBe("Administration");
  });

  it("names the workspace a shared record was reached from, as the rail does", async () => {
    nav.pathname = "/admin/drivers/d1";
    await frame({ ...both, remembered: "compliance" });
    expect(where()).toBe("Compliance");
    cleanup();
    document.cookie = "staff_workspace=; path=/admin; max-age=0";
    document.cookie = "staff_workspace=; max-age=0";
    await frame({ ...both, remembered: "operations" });
    expect(where()).toBe("Operations");
  });
});

describe("staff frame", () => {
  it("opens the phone drawer, closes it and returns focus to its button", async () => {
    const user = userEvent.setup();
    await frame();
    const open = screen.getByRole("button", { name: "Open menu" });
    await user.click(open);
    const drawer = document.getElementById("staff-drawer")!;
    expect(drawer).toHaveAttribute("open");
    expect(within(drawer).getByRole("button", { name: "Close menu" })).toHaveFocus();
    await user.click(within(drawer).getByRole("button", { name: "Close menu" }));
    expect(drawer).not.toHaveAttribute("open");
    expect(open).toHaveFocus();
  });

  it("closes the phone drawer on a link to the page already open", async () => {
    const user = userEvent.setup();
    nav.pathname = "/admin/drivers";
    await frame();
    await user.click(screen.getByRole("button", { name: "Open menu" }));
    const drawer = document.getElementById("staff-drawer")!;
    const link = within(drawer).getAllByRole("link", { name: /^Drivers/ })[0]!;
    link.addEventListener("click", (event) => event.preventDefault());
    await user.click(link);
    expect(drawer).not.toHaveAttribute("open");
  });

  it("opens change password from the account menu and returns focus after", async () => {
    const user = userEvent.setup();
    const rail = await frame();
    const account = rail.getByRole("button", { name: /Efe Okoro/ });
    expect(account).toHaveTextContent("EO");
    expect(account).toHaveTextContent("Super Admin");
    await user.click(account);
    expect(rail.getByRole("menuitem", { name: "Sign out" })).toBeVisible();
    // Every item in the account menu has its icon, or the menu would mix.
    for (const name of ["Sign out", "Change password"])
      expect(rail.getByRole("menuitem", { name }).querySelector("svg")).not.toBeNull();
    await user.click(rail.getByRole("menuitem", { name: "Change password" }));
    const dialog = screen.getByRole("dialog", { name: "Change password" });
    expect(within(dialog).getByText("Password form")).toBeVisible();
    await user.click(within(dialog).getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog", { name: "Change password" })).toBeNull();
    expect(account).toHaveFocus();
  });

  it("renders the page in the main landmark with search, notices and the date", async () => {
    await frame();
    expect(within(screen.getByRole("main")).getByRole("heading", { name: "Page" })).toBeVisible();
    expect(screen.getByText("Search")).toBeVisible();
    expect(screen.getByText("Notices")).toBeVisible();
    expect(screen.getByText("Today")).toBeVisible();
  });
});
