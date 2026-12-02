import { test, expect, type Page } from "@playwright/test";

/**
 * Staff console against the seeded stack, where every demo staff login is Super Admin
 * until its department's workspace is live: the shell, the Overview, Administration and
 * the existing pages reached from the workspace menus.
 */

async function loginAsAdmin(page: Page) {
  await page.goto("/login");
  await page.getByLabel("Email").fill("admin@demo.mobility.local");
  await page.getByLabel("Password").fill("DemoAdmin12345!");
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForURL("**/admin");
}

async function openCampaign(page: Page, name: string) {
  const session = (await page.context().cookies()).find(
    (cookie) => cookie.name === "mobility_session",
  );
  const response = await page.request.get(
    `${process.env.E2E_API_BASE_URL ?? "http://localhost:8000"}/api/v1/admin/campaigns?q=${encodeURIComponent(name)}`,
    { headers: { Authorization: `Bearer ${session!.value}` } },
  );
  expect(response.ok()).toBe(true);
  const campaign = (await response.json()).items.find(
    (item: { name: string }) => item.name === name,
  );
  expect(campaign).toBeTruthy();
  await page.goto(`/admin/campaigns/${campaign.id}`);
}

/** The staff menu that is on screen: the rail on desktop, the drawer on a phone. */
async function staffMenu(page: Page) {
  const open = page.getByRole("button", { name: "Open menu" });
  if (await open.isVisible()) await open.click();
  return page.getByRole("navigation", { name: "Staff menu" }).filter({ visible: true });
}

async function expectNoHorizontalOverflow(page: Page) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  );
  expect(overflow).toBeLessThanOrEqual(1);
}

/** Today in Nigeria as yyyy-mm-dd. */
const lagosToday = () =>
  new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Lagos" }).format(new Date());

test("a Super Admin lands on the Overview with every workspace in the menu", async ({ page }) => {
  await loginAsAdmin(page);
  await expect(page.getByRole("heading", { level: 1, name: "Overview" })).toBeVisible();
  await expect(page.getByRole("region", { name: "This month and today" })).toBeVisible();
  await expect(page.getByText("Running", { exact: false })).toHaveCount(0);
  await expect(page.getByText(/profit/i)).toHaveCount(0);
  const menu = await staffMenu(page);
  for (const item of [
    "Overview",
    "Operations",
    "Compliance",
    "Finance",
    "Customer Service",
    "Administration",
  ])
    await expect(menu.getByRole("link", { name: new RegExp(`^${item}`) })).toBeVisible();
  await expectNoHorizontalOverflow(page);
});

test("the switcher moves into Finance and back, and existing pages open from its menu", async ({
  page,
}) => {
  await loginAsAdmin(page);
  await (await staffMenu(page)).getByRole("link", { name: /^Finance/ }).click();
  await page.waitForURL("**/admin/finance");
  await expect(page.getByRole("heading", { level: 1, name: "Finance" })).toBeVisible();
  await (await staffMenu(page)).getByRole("link", { name: /^Money/ }).click();
  await page.waitForURL("**/admin/money");
  await expect(page.getByRole("heading", { name: "Money", exact: true })).toBeVisible();

  await staffMenu(page);
  const switcher = page
    .getByRole("button", { name: /Workspace:\s*Finance/ })
    .filter({ visible: true });
  await switcher.click();
  await expect(switcher).toHaveAttribute("aria-expanded", "true");
  const options = page.getByRole("menu", { name: "Workspaces" });
  await expect(options.getByRole("menuitem", { name: /^Finance/ })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(switcher).toBeFocused();
  await switcher.click();
  await options.getByRole("menuitem", { name: /^Compliance/ }).click();
  await page.waitForURL("**/admin/compliance");
  await (await staffMenu(page)).getByRole("link", { name: /^Trip checks/ }).click();
  await expect(page.getByRole("heading", { name: "Trip checks", exact: true })).toBeVisible();

  await staffMenu(page);
  await page
    .getByRole("button", { name: /Workspace:\s*Compliance/ })
    .filter({ visible: true })
    .click();
  await page
    .getByRole("menu", { name: "Workspaces" })
    .getByRole("menuitem", { name: /^Overview/ })
    .click();
  await page.waitForURL(/\/admin$/);
  await expect(page.getByRole("heading", { level: 1, name: "Overview" })).toBeVisible();
});

test("a staff member's departments change only with the right password", async ({
  page,
}, testInfo) => {
  // Each browser project owns a different login so their changes cannot race.
  const name = testInfo.project.name === "mobile-chrome" ? "Olumide Fashola" : "Chiamaka Obi";
  await loginAsAdmin(page);
  await (await staffMenu(page)).getByRole("link", { name: /^Administration/ }).click();
  await page.waitForURL("**/admin/administration");
  const staff = page.getByRole("table", { name: "Staff logins" });
  await expect(staff.getByRole("link", { name: "Hauwa Sani" })).toBeVisible();
  await staff.getByRole("link", { name }).click();
  await expect(page.getByRole("heading", { level: 2, name })).toBeVisible();

  const superAdmin = page.getByRole("checkbox", { name: /Super Admin/ });
  if (await superAdmin.isChecked()) await superAdmin.uncheck();
  const finance = page.getByRole("checkbox", { name: "Finance", exact: true });
  if (await finance.isChecked()) await page.getByRole("checkbox", { name: "Compliance" }).click();
  else await finance.check();
  const save = page.getByRole("button", { name: "Save departments" });
  await save.click();

  const dialog = page.getByRole("alertdialog", { name: `Change ${name}'s departments?` });
  await expect(dialog).toContainText("signed out everywhere");
  await dialog.getByLabel("Your password").fill("not-my-password");
  await dialog.getByRole("button", { name: "Change departments" }).click();
  await expect(dialog.getByText("That password isn't right.")).toBeVisible();
  await dialog.getByLabel("Your password").fill("DemoAdmin12345!");
  await dialog.getByRole("button", { name: "Change departments" }).click();
  await expect(page.getByRole("status").getByText(`${name}'s departments changed.`)).toBeVisible();
  await expect(dialog).not.toBeVisible();
  await expect(superAdmin).not.toBeChecked();
});

test("suspending a staff login asks first and can be kept active", async ({ page }) => {
  await loginAsAdmin(page);
  await page.goto("/admin/administration");
  await page
    .getByRole("table", { name: "Staff logins" })
    .getByRole("link", { name: "Hauwa Sani" })
    .click();
  await page.getByRole("button", { name: "Suspend", exact: true }).click();
  const confirmation = page.getByRole("alertdialog");
  await expect(confirmation).toContainText("Suspend Hauwa Sani?");
  await confirmation.getByRole("button", { name: "Keep account active" }).click();
  await expect(confirmation).not.toBeVisible();
});

test("activity filters by person and Nigeria day", async ({ page }) => {
  await loginAsAdmin(page);
  await page.goto("/admin/administration/activity");
  const filters = page.getByRole("search", { name: "Filter activity" });
  // Each change applies at once (a new page load); there is no Show button.
  await expect(filters.getByRole("button", { name: "Show" })).toHaveCount(0);
  const apply = async (change: () => Promise<unknown>, url: RegExp) => {
    // The form applies changes once the page is interactive.
    await page.waitForLoadState("networkidle");
    await change();
    await expect(page).toHaveURL(url);
  };
  await apply(
    () =>
      filters.getByLabel("Person", { exact: true }).selectOption({ label: "Folashade Akinwale" }),
    /person=[0-9a-f-]{36}/,
  );
  await apply(
    () => filters.getByLabel("From", { exact: true }).fill(lagosToday()),
    new RegExp(`from=${lagosToday()}`),
  );
  await apply(
    () => filters.getByLabel("To", { exact: true }).fill(lagosToday()),
    new RegExp(`to=${lagosToday()}`),
  );
  const table = page.getByRole("table", { name: "Activity" });
  await expect(table.getByRole("row").filter({ hasText: "Signed in" }).first()).toBeVisible();
  await expect(filters.getByRole("link", { name: "Clear" })).toBeVisible();
});

test("the old settings pages are gone", async ({ page }) => {
  await loginAsAdmin(page);
  for (const path of [
    "/admin/settings/staff",
    "/admin/settings/activity",
    "/admin/settings/support-tools",
  ]) {
    const response = await page.goto(path);
    expect(response?.status(), path).toBe(404);
  }
});

test("the shell is keyboard operable: skip link and, on a phone, the drawer", async ({
  page,
}, testInfo) => {
  await loginAsAdmin(page);
  // A fresh page load: after the sign-in form, the browser resumes Tab order from where
  // the form was, not from the top of the new page.
  await page.goto("/admin");
  await page.waitForLoadState("networkidle");
  await page.keyboard.press("Tab");
  const skip = page.getByRole("link", { name: "Skip to content" });
  await expect(skip).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/#main$/);

  if (testInfo.project.name !== "mobile-chrome") return;
  const open = page.getByRole("button", { name: "Open menu" });
  await open.focus();
  await page.keyboard.press("Enter");
  const drawer = page.getByRole("dialog", { name: "Menu" });
  await expect(drawer).toBeVisible();
  await expect(drawer.getByRole("button", { name: "Close menu" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(drawer).not.toBeVisible();
  await expect(open).toBeFocused();
  await expectNoHorizontalOverflow(page);
});

test("driver and vehicle hubs show the seeded fleet with safe suspension", async ({ page }) => {
  await loginAsAdmin(page);
  await page.goto("/admin/drivers?tab=active&q=Emeka");
  await page.getByRole("link", { name: /Emeka Nwankwo/ }).click();
  await expect(page.getByRole("heading", { name: "Emeka Nwankwo" })).toBeVisible();
  await page.getByRole("button", { name: "Suspend", exact: true }).first().click();
  await expect(page.getByRole("alertdialog")).toContainText("Suspend Emeka Nwankwo?");
  await page.getByRole("alertdialog").getByRole("button", { name: "Keep driver active" }).click();
  await expect(page.getByText("ABJ-482-KD", { exact: true }).first()).toBeVisible();
  await page.locator("#cars").getByRole("button", { name: "Suspend", exact: true }).click();
  await expect(page.getByRole("alertdialog")).toContainText("Suspend ABJ-482-KD?");
  await page.getByRole("alertdialog").getByRole("button", { name: "Keep car active" }).click();
});

test("assignments section lists the seeded pairing", async ({ page }) => {
  await loginAsAdmin(page);
  await openCampaign(page, "Marula Kitchens — Abuja Lunch Routes");
  await expect(page.getByText("Marula Kitchens — Abuja Lunch Routes").first()).toBeVisible();
  await expect(page.getByText("Offer a job · Find drivers")).toBeVisible();
  const row = page.locator('#drivers div[id^="job-"]').filter({ hasText: "Emeka Nwankwo" }).first();
  const trigger = row.getByRole("button", { name: "Cancel" });
  await trigger.click();
  const confirmation = page.getByRole("alertdialog");
  await expect(confirmation).toContainText("Cancel Emeka Nwankwo?");
  await expect(confirmation.getByRole("button", { name: "Keep job" })).toBeFocused();
  for (let index = 0; index < 4; index += 1) {
    await page.keyboard.press("Tab");
    await expect
      .poll(() => confirmation.evaluate((dialog) => dialog.contains(document.activeElement)))
      .toBe(true);
  }
  await page.keyboard.press("Escape");
  await expect(confirmation).not.toBeVisible();
  await expect(trigger).toBeFocused();
});

test("fraud page renders with status filters", async ({ page }) => {
  await loginAsAdmin(page);
  await page.goto("/admin/trip-checks");
  await expect(page.getByRole("heading", { name: "Trip checks", exact: true })).toBeVisible();
  await expect(
    page
      .getByRole("navigation", { name: "Status", exact: true })
      .getByRole("link", { name: "Needs attention" }),
  ).toBeVisible();
  await expect(
    page
      .getByRole("navigation", { name: "Status", exact: true })
      .getByRole("link", { name: "Problem confirmed" }),
  ).toBeVisible();
});

test("fraud review moves an isolated open flag directly to dismissal with a reason", async ({
  page,
}, testInfo) => {
  await loginAsAdmin(page);
  await page.goto("/admin/trip-checks");

  // Fresh rich-seed stacks contain several flags. Each browser project owns a
  // different row so their state transitions cannot race with one another.
  const projectRow = testInfo.project.name === "mobile-chrome" ? 1 : 0;
  await page
    .locator("main li")
    .filter({ hasText: "Needs attention" })
    .locator('a[href*="flag="]')
    .nth(projectRow)
    .click();
  const drawer = page.getByRole("dialog");
  await expect(drawer.getByLabel("Review note")).toBeVisible();
  await drawer
    .getByLabel("Review note")
    .fill("The route matches the delivery stops and the photos are clear.");
  await drawer.getByRole("button", { name: "Clear", exact: true }).click();
  await expect(drawer.getByText(/review is final/i)).toBeVisible();
});

test("payouts section lists calculations and the trip pipeline", async ({ page }) => {
  await loginAsAdmin(page);
  await page.goto("/admin/money");
  await expect(page.getByRole("heading", { name: "Money", exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Payment runs" })).toBeVisible();
  await page.getByRole("link", { name: "Ready to pay", exact: true }).click();
  await page.waitForURL("**tab=ready*");
  await expect(page.getByRole("heading", { name: "Available earnings" })).toBeVisible();
  // Seeded + processed calculations exist with final payouts
  await expect(page.getByText(/₦[\d,]+/).first()).toBeVisible();
});

test("daily-rate terms show the frozen version and publishing controls", async ({ page }) => {
  await loginAsAdmin(page);
  await openCampaign(page, "Marula Kitchens — Abuja Lunch Routes");
  await page.locator("#pay-terms summary").click();
  await expect(page.locator("#pay-terms").getByText("Pay history")).toBeVisible();
  await expect(
    page.locator("#pay-terms").getByRole("columnheader", { name: "Pay from", exact: true }),
  ).toBeVisible();
  await expect(
    page
      .locator("#pay-terms")
      .getByText(/10,000/)
      .first(),
  ).toBeVisible();
  await expect(page.getByLabel("Day rate (₦)")).toBeVisible();
  await expect(page.getByRole("button", { name: "Publish daily rate" })).toBeVisible();
});

test("corrections screen offers projection, draft creation and the order queue", async ({
  page,
}) => {
  await loginAsAdmin(page);
  await page.goto("/admin/money");
  // The retired direct recompute is replaced by a pointer to correction orders.
  await page.getByRole("link", { name: "Corrections", exact: true }).click();
  await page.waitForURL("**tab=corrections*");
  // REQ-335: the seed no longer stages ₦0 correction orders, so the queue may start empty.
  await page.getByText("Correct a driver's pay").click();
  await expect(page.getByRole("button", { name: "Create pay correction" })).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Correction status" })).toBeVisible();
});
