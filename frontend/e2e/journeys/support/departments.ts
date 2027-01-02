import { expect, type Locator, type Page } from "@playwright/test";
import { act, readAs, sessionOf, type Person } from "./people";
import { API } from "./system";

/**
 * Terrax Media's departments: who works in each, and what each may do, written out from
 * app/core/staff_access.py and "Staff departments" in docs/client-decisions.md.
 */

export type Department =
  "Super Admin" | "Operations" | "Compliance" | "Finance" | "Customer Service";

export const HOME: Record<Department, string> = {
  "Super Admin": "/admin",
  Operations: "/admin/operations",
  Compliance: "/admin/compliance",
  Finance: "/admin/finance",
  "Customer Service": "/admin/customer-service",
};

const MENU: Record<Department, string[]> = {
  "Super Admin": [
    "Overview",
    "Operations",
    "Compliance",
    "Finance",
    "Customer Service",
    "Administration",
  ],
  Operations: ["Dashboard", "Campaigns", "Drivers", "Cars", "Jobs", "Tracking"],
  Compliance: ["Reviews", "Drivers", "Cars"],
  Finance: ["Dashboard", "Advertiser payments", "Driver payouts"],
  "Customer Service": ["Inbox", "Companies"],
};

/** The pages only one department opens. Super Admin opens them all. */
const PAGES: [string, Department][] = [
  ["/admin/operations", "Operations"],
  ["/admin/drivers/new", "Operations"],
  ["/admin/compliance", "Compliance"],
  ["/admin/finance", "Finance"],
  ["/admin/finance/payments", "Finance"],
  ["/admin/finance/payouts", "Finance"],
  ["/admin/customer-service", "Customer Service"],
  ["/admin/companies", "Customer Service"],
  ["/admin/administration", "Super Admin"],
  ["/admin/administration/staff/new", "Super Admin"],
  ["/admin/administration/activity", "Super Admin"],
  ["/admin/administration/system", "Super Admin"],
];

/** Records every department reads; what can be done on them is in ACTIONS. */
const SHARED = ["campaigns", "drivers", "cars", "jobs", "tracking"].map((page) => `/admin/${page}`);

/** What a record's page offers, and to whom besides Super Admin. */
const ACTIONS: Record<"driver" | "company" | "campaign" | "money", [string, Department[]][]> = {
  driver: [
    ["Edit details", ["Operations"]],
    ["Offer a job", ["Operations"]],
    ["Suspend driver", ["Operations", "Compliance"]],
  ],
  company: [
    ["Edit details", ["Customer Service"]],
    ["Suspend company", []],
    ["Suspend login", []],
  ],
  campaign: [["Cancel campaign", ["Operations"]]],
  money: [["Revise quotation", ["Finance"]]],
};

const NOBODY = "00000000-0000-4000-8000-000000000000";
const NEW_STAFF = {
  email: "no.one@terrax.example",
  password: "No one chooses this",
  full_name: "No One",
  role: "admin",
  status: "active",
};
type Method = "GET" | "POST" | "PATCH";

/**
 * What the server is asked for, and who may ask besides Super Admin. Every id names nothing
 * and every body leaves something out, so a request that is let through still can't do anything.
 */
const REQUESTS: [Method, string, Department[], object?][] = [
  ["POST", "/drivers", ["Operations"]],
  ["PATCH", "/drivers/{}", ["Operations"], { license_number: "X" }],
  ["PATCH", "/drivers/{}", ["Operations", "Compliance"], { onboarding_status: "suspended" }],
  ["POST", "/fleets/{}/suspend", ["Operations", "Compliance"]],
  ["POST", "/campaign-assignments", ["Operations"]],
  ["POST", "/campaign-assignments/{}/files/uploads", ["Operations"]],
  ["POST", "/campaigns/{}/approve", ["Operations"]],
  ["POST", "/campaigns/{}/production-start", ["Operations"]],
  ["POST", "/campaigns/{}/cancel", ["Operations"]],
  ["POST", "/reports/{}/artifacts/pdf/download", ["Operations", "Customer Service"]],

  ["POST", "/drivers/{}/documents/person-payee-decision", ["Compliance"]],
  ["POST", "/kyc/submissions/{}/nin/reveal", ["Compliance"]],
  ["POST", "/drivers/{}/vehicles/{}/submissions/{}/decision", ["Compliance"]],
  ["POST", "/creatives/{}/approve", ["Compliance"]],
  ["POST", "/installation-evidence/{}/approve", ["Compliance"]],
  ["POST", "/fraud-flags/{}/review/resolve", ["Compliance"]],
  ["GET", "/fraud-flags/{}/route", ["Compliance"]],

  ["POST", "/payees/bank-account-versions/{}/reveal", ["Finance", "Compliance"]],
  ["POST", "/payees/bank-account-versions/{}/payout-verification", ["Finance"]],
  ["POST", "/quote-requests/{}/revisions", ["Finance"]],
  ["POST", "/commercial-terms/{}/invoice", ["Finance"]],
  ["POST", "/billing/manual-transfers", ["Finance"]],
  ["POST", "/refunds", ["Finance"]],
  ["POST", "/campaigns/{}/financial-authority", ["Finance"]],
  ["POST", "/campaigns/{}/budget-policy-resume", ["Finance"]],
  ["POST", "/campaigns/{}/payout-revisions", ["Finance"]],
  ["POST", "/payout-batches/pay", ["Finance"]],
  ["POST", "/payouts/automatic/pause", ["Finance"]],
  ["POST", "/payouts/correction-orders", ["Finance"]],

  ["POST", "/advertiser-organizations", ["Customer Service"]],
  ["PATCH", "/advertiser-organizations/{}/company", ["Customer Service"], { name: "X" }],
  [
    "PATCH",
    "/advertiser-organizations/{}/company",
    ["Customer Service", "Finance"],
    { billing_email: "x@lemon.example" },
  ],
  ["PATCH", "/advertiser-organizations/{}/company", [], { status: "suspended" }],
  ["POST", "/campaign-enquiries/{}/close", ["Customer Service"]],
  ["POST", "/complaints/{}/messages", ["Customer Service"]],
  ["POST", "/fraud-disputes/{}/reply", ["Customer Service"]],
  ["POST", "/manual-driver-contact-tasks/{}/complete", ["Customer Service"]],

  ["GET", "/overview-summary", []],
  ["GET", "/audit-events", []],
  // Whole but for the acting password, which only a Super Admin is then asked for.
  ["POST", "/users", [], { ...NEW_STAFF, staff_departments: ["super_admin"] }],
  ["POST", "/users/{}/temporary-password", []],
  ["POST", "/trips/{}/recompute-analytics", []],
];

/** The subject of every email an address got. */
export async function emailsTo(page: Page, address: string): Promise<string[]> {
  const inbox = await page.request.get("http://127.0.0.1:38025/api/v1/search", {
    params: { query: `to:"${address}"` },
  });
  expect(inbox.ok(), "the inbox answers").toBe(true);
  return (await inbox.json()).messages.map((message: { Subject: string }) => message.Subject);
}

/** Signs a staff member in; they land in their department's workspace. */
export async function signInStaff(page: Page, person: Person, department: Department) {
  await page.context().clearCookies();
  await tryToSignIn(page, person.email, person.password);
  await page.waitForURL((url) => url.pathname === HOME[department]);
}

export async function tryToSignIn(page: Page, email: string, password: string) {
  await page.goto("/login");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
}

/** This session is over: the server refuses it, and the next page is the sign-in page. */
export async function isSignedOut(page: Page, next: string) {
  expect((await readAs(page, "/me")).status, "the open session is refused").toBe(401);
  await page.goto(next);
  await page.waitForURL("**/login**");
}

/** Opens a record from its list, by its name. Returns its address. */
export async function openRecord(page: Page, list: string, name: string): Promise<string> {
  await page.goto(list);
  await page.getByRole("link", { name, exact: true }).first().click();
  await page.waitForURL(/\/[0-9a-f-]{36}(\?|$)/);
  await expect(page.getByRole("heading", { level: 1, name })).toBeVisible();
  return new URL(page.url()).pathname;
}

const offered = (page: Page, name: string): Locator =>
  page
    .getByRole("button", { name, exact: true })
    .or(page.getByRole("menuitem", { name, exact: true }));

/** A page with three or more other actions keeps them behind this button. */
async function openMoreActions(page: Page) {
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  const more = page.getByRole("button", { name: "More actions", exact: true });
  if (!(await more.count())) return;
  await expect(async () => {
    if (!(await page.getByRole("menuitem").count())) await more.click();
    await expect(page.getByRole("menuitem").first()).toBeVisible({ timeout: 1_000 });
  }).toPass({ timeout: 15_000 });
}

/** One of a record's actions, wherever its page keeps it. */
export async function recordAction(
  page: Page,
  name: string,
  confirm: string,
  fill?: (dialog: Locator) => Promise<void>,
) {
  await openMoreActions(page);
  await act(page, name, confirm, fill);
}

/** On these records, the page offers this department its own actions and no one else's. */
export async function isOfferedOnly(
  page: Page,
  department: Department,
  records: Record<keyof typeof ACTIONS, string>,
) {
  for (const kind of Object.keys(ACTIONS) as (keyof typeof ACTIONS)[]) {
    await page.goto(records[kind]);
    await openMoreActions(page);
    for (const [name, who] of ACTIONS[kind]) {
      const may = department === "Super Admin" || who.includes(department);
      await expect
        .soft(offered(page, name), `${department}, ${kind}: "${name}"`)
        .toHaveCount(may ? 1 : 0);
    }
  }
}

/** The menu, the pages and the server all give this department its own work and no more. */
export async function mayDoOnly(page: Page, department: Department) {
  await page.goto(HOME[department]);
  await expect(
    page.getByRole("navigation", { name: "Staff menu" }).locator(".staff-menu-label"),
  ).toHaveText(MENU[department]);

  const all = department === "Super Admin";
  for (const [where, owner] of PAGES) {
    await page.goto(where);
    const title = page.getByRole("heading", { level: 1 });
    const refusal = page.getByRole("heading", { name: `This belongs to ${owner}`, exact: true });
    await expect(title.or(refusal).first()).toBeVisible();
    await expect
      .soft(refusal, `${department} opening ${where}`)
      .toHaveCount(all || owner === department ? 0 : 1);
  }
  for (const where of SHARED) {
    await page.goto(where);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  }
  if (!all) {
    await page.goto(HOME["Super Admin"]);
    await page.waitForURL((url) => url.pathname === HOME[department]);
  }

  const session = await sessionOf(page);
  for (const [method, path, who, data = {}] of REQUESTS) {
    const what = `${department}, ${method} ${path} ${JSON.stringify(data)}`;
    const answer = await page.request.fetch(`${API}/admin${path.replaceAll("{}", NOBODY)}`, {
      method,
      headers: { Authorization: `Bearer ${session}` },
      ...(method === "GET" ? {} : { data }),
    });
    const code = answer.ok() ? "" : (await answer.json()).error?.code;
    if (!all && !who.includes(department))
      expect.soft([answer.status(), code], what).toEqual([403, "FORBIDDEN_DEPARTMENT"]);
    else if (path === "/users")
      expect.soft([answer.status(), code], what).toEqual([401, "INVALID_CREDENTIALS"]);
    else
      expect
        .soft(method === "GET" ? [200, 404] : [404, 409, 422], `${what}: ${code}`)
        .toContain(answer.status());
  }
}
