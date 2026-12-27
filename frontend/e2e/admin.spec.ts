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
  // No "Running" label of its own; the note "of N cars on running jobs" is a different thing.
  await expect(page.getByText("Running", { exact: true })).toHaveCount(0);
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
  // The Dashboard reads every money source's oldest rows before it shows.
  await expect(page.getByRole("heading", { level: 1, name: "Dashboard" })).toBeVisible({
    timeout: 15_000,
  });
  await (await staffMenu(page)).getByRole("link", { name: /^Driver payouts/ }).click();
  await page.waitForURL("**/admin/finance/payouts");
  await expect(page.getByRole("heading", { name: "Driver payouts", exact: true })).toBeVisible();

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
  // Compliance's queues are one Reviews page.
  await (await staffMenu(page)).getByRole("link", { name: /^Reviews/ }).click();
  await page.waitForURL("**/admin/compliance**");
  await expect(page.getByRole("heading", { name: "Reviews", exact: true })).toBeVisible();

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
  await expect(page.getByRole("heading", { level: 1, name })).toBeVisible();

  const superAdmin = page.getByRole("checkbox", { name: /Super Admin/ });
  if (await superAdmin.isChecked()) await superAdmin.uncheck();
  const finance = page.getByRole("checkbox", { name: "Finance", exact: true });
  if (await finance.isChecked()) await page.getByRole("checkbox", { name: "Compliance" }).click();
  else await finance.check();
  const save = page.getByRole("button", { name: "Save departments" });
  await save.click();

  const dialog = page.getByRole("dialog", { name: `Change ${name}'s departments?` });
  await expect(dialog).toContainText("They are signed out and get the new access");
  await dialog.getByLabel("Your password").fill("not-my-password");
  await dialog.getByRole("button", { name: "Change departments" }).click();
  await expect(dialog.getByText("That password isn't right.")).toBeVisible();
  await dialog.getByLabel("Your password").fill("DemoAdmin12345!");
  await dialog.getByRole("button", { name: "Change departments" }).click();
  await expect(page.getByRole("status").getByText(`${name}'s departments changed`)).toBeVisible();
  await expect(dialog).not.toBeVisible();
  await expect(superAdmin).not.toBeChecked();
});

test("a temporary password set by a Super Admin must be replaced at the next sign-in", async ({
  page,
}, testInfo) => {
  // Each browser project owns a different login so their changes cannot race.
  const [name, email] =
    testInfo.project.name === "mobile-chrome"
      ? ["Olumide Fashola", "olumide.fashola@terraxmedia.com"]
      : ["Chiamaka Obi", "chiamaka.obi@terraxmedia.com"];
  // A retry must not re-enter the password an earlier attempt already set.
  const temporary = `Temporary-${testInfo.retry}-${Date.now()}`;
  await loginAsAdmin(page);
  await page.goto("/admin/administration");
  await page.waitForLoadState("networkidle");
  await page.getByRole("table", { name: "Staff logins" }).getByRole("link", { name }).click();
  await page.waitForURL(/\/admin\/administration\/staff\/[0-9a-f-]{36}$/);
  const dialog = page.getByRole("dialog", { name: `Set a temporary password for ${name}?` });
  // A click before the page is interactive opens nothing; press again until it asks.
  await expect(async () => {
    if (!(await dialog.isVisible()))
      await page.getByRole("button", { name: "Set temporary password" }).click();
    await expect(dialog).toBeVisible({ timeout: 2_000 });
  }).toPass();
  await expect(dialog).toContainText("signed out everywhere");
  await expect(dialog.getByRole("button", { name: "Close" })).toBeVisible();

  await dialog.getByLabel("Temporary password").fill("short");
  await dialog.getByLabel("Your password").fill("not-my-password");
  await dialog.getByRole("button", { name: "Set password" }).click();
  await expect(dialog.getByText("Use a password of at least 12 characters.")).toBeVisible();
  await dialog.getByLabel("Temporary password").fill(temporary);
  await dialog.getByRole("button", { name: "Set password" }).click();
  await expect(dialog.getByText("That password isn't right.")).toBeVisible();
  await expect(dialog.getByLabel("Temporary password")).toHaveValue(temporary);
  await dialog.getByLabel("Your password").fill("DemoAdmin12345!");
  await dialog.getByRole("button", { name: "Set password" }).click();
  await expect(
    page.getByRole("status").getByText(`Temporary password set for ${name}`),
  ).toBeVisible();
  await expect(dialog).not.toBeVisible();

  // The staff member signs in with it and can only choose their own password.
  await page.context().clearCookies();
  await page.goto("/login");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(temporary);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForURL("**/change-password");
  await expect(page.getByText("Replace the temporary password before continuing.")).toBeVisible();
  await page.goto("/admin");
  await page.waitForURL("**/change-password");
});

test("suspending a staff login asks first and can be cancelled", async ({ page }) => {
  await loginAsAdmin(page);
  await page.goto("/admin/administration");
  // Wait for the list to be interactive: a click during hydration can be lost.
  await page.waitForLoadState("networkidle");
  await page
    .getByRole("table", { name: "Staff logins" })
    .getByRole("link", { name: "Hauwa Sani" })
    .click();
  await page.waitForURL(/\/admin\/administration\/staff\/[0-9a-f-]{36}$/);
  const confirmation = page.getByRole("dialog", { name: "Suspend Hauwa Sani?" });
  // A click before the page is interactive opens nothing; press again until it asks.
  await expect(async () => {
    if (!(await confirmation.isVisible()))
      await page.getByRole("button", { name: "Suspend", exact: true }).click();
    await expect(confirmation).toBeVisible({ timeout: 2_000 });
  }).toPass();
  await expect(confirmation).toContainText("They are signed out now");
  await confirmation.getByRole("button", { name: "Cancel" }).click();
  await expect(confirmation).not.toBeVisible();
});

test("activity filters by person and Nigeria day", async ({ page }, testInfo) => {
  await loginAsAdmin(page);
  await page.goto("/admin/administration/activity");
  const filters = page.getByRole("search", { name: "Filter activity" });
  // Each change applies at once (a new page load); there is no Search button.
  await expect(filters.getByRole("button", { name: "Search" })).toHaveCount(0);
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
  // On a phone the dates wait behind Filters, which stays open once one of them is set.
  await page.waitForLoadState("networkidle");
  if (testInfo.project.name === "mobile-chrome")
    await filters.getByRole("button", { name: "Filters" }).click();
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

test("the driver page suspends the driver or one car only after a confirmation", async ({
  page,
}) => {
  await loginAsAdmin(page);
  await page.goto("/admin/drivers?status=on_a_job&q=Emeka");
  await page.getByRole("link", { name: "Emeka Nwankwo" }).click();
  await expect(page.getByRole("heading", { name: "Emeka Nwankwo" })).toBeVisible();
  await page.getByRole("main").getByRole("button", { name: "More actions" }).click();
  await page.getByRole("menuitem", { name: "Suspend driver" }).click();
  const confirm = page.getByRole("dialog", { name: "Suspend Emeka Nwankwo?" });
  await expect(confirm).toBeVisible();
  await confirm.getByRole("button", { name: "Cancel" }).click();
  await expect(confirm).toBeHidden();

  await page
    .getByRole("navigation", { name: "Driver" })
    .getByRole("link", { name: "Cars" })
    .click();
  await page.waitForURL("**tab=cars*");
  await page.getByRole("button", { name: "Suspend ABJ-482-KD" }).click();
  const car = page.getByRole("dialog", { name: "Suspend ABJ-482-KD?" });
  await expect(car).toBeVisible();
  await car.getByRole("button", { name: "Cancel" }).click();
  await expect(car).toBeHidden();
});

test("a campaign's Cars tab lists the seeded job with a keyboard-safe Remove from campaign", async ({
  page,
}) => {
  await loginAsAdmin(page);
  await openCampaign(page, "Marula Kitchens — Abuja Lunch Routes");
  await page
    .getByRole("navigation", { name: "Campaign" })
    .getByRole("link", { name: "Cars" })
    .click();
  await page.waitForURL("**tab=cars*");
  const row = page.getByRole("main").getByRole("row").filter({ hasText: "Emeka Nwankwo" }).first();
  const trigger = row.getByRole("button", { name: "Remove from campaign" });
  await trigger.click();
  const confirmation = page.getByRole("dialog", { name: "Remove this car from the campaign?" });
  await expect(confirmation).toContainText("Emeka Nwankwo");
  await expect(confirmation.getByRole("textbox", { name: "Reason" })).toBeVisible();
  for (let index = 0; index < 4; index += 1) {
    await page.keyboard.press("Tab");
    await expect
      .poll(() => confirmation.evaluate((dialog) => dialog.contains(document.activeElement)))
      .toBe(true);
  }
  await page.keyboard.press("Escape");
  await expect(confirmation).toBeHidden();
  await expect(trigger).toBeFocused();
});

test("Compliance's trip queue opens a trip review with its decisions", async ({ page }) => {
  await loginAsAdmin(page);
  await page.goto("/admin/compliance?kind=trips");
  await expect(page.getByRole("heading", { name: "Reviews", exact: true })).toBeVisible();
  // One table: the Type dropdown says which reviews it lists.
  await expect(page.getByRole("main").getByRole("combobox", { name: "Type" })).toHaveValue("trips");
  await page.locator('main a[href^="/admin/compliance/trips/"]').first().click();
  await expect(page.getByRole("heading", { name: "Why it was flagged" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Clear trip" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Confirm problem" })).toBeVisible();
});

test("a review offers its decisions only once ready, with a keyboard-safe refusal", async ({
  page,
}) => {
  await loginAsAdmin(page);
  // The seeded applicant still waits for Finance's bank check: their review says so and
  // offers no decision until then (the seed leaves Compliance's driver queue empty).
  await page.goto("/admin/drivers?q=Nneka");
  await page.getByRole("main").getByRole("link", { name: "Nneka Umeh" }).click();
  await page.waitForURL(/\/admin\/drivers\/[0-9a-f-]{36}$/);
  await page.goto(`/admin/compliance/drivers/${page.url().split("/").at(-1)}`);
  await expect(page.getByRole("main")).toContainText("Waiting for Finance's bank check.");
  await expect(page.getByRole("button", { name: "Ask for changes" })).toHaveCount(0);

  // The seeded car waiting in Compliance's queue has both decisions once its documents are shown.
  await page.goto("/admin/compliance?kind=cars");
  await page.locator('main a[href^="/admin/compliance/cars/"]').first().click();
  await page.waitForURL(/\/admin\/compliance\/cars\/[0-9a-f-]{36}/);
  const ask = page.getByRole("button", { name: "Ask for changes" });
  await expect(ask).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Approve", exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Show documents" }).click();
  await ask.click();
  const dialog = page.getByRole("dialog", { name: "Ask for changes" });
  await expect(dialog.getByRole("group", { name: "What needs to change" })).toBeVisible();
  // A select is named by its label alone.
  await expect(dialog.getByRole("combobox", { name: "Reason", exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(ask).toBeFocused();
  await expectNoHorizontalOverflow(page);
});

test("an in-person check is recorded from a trip review", async ({ page }) => {
  await loginAsAdmin(page);
  await page.goto("/admin/compliance?kind=trips");
  await page.locator('main a[href^="/admin/compliance/trips/"]').last().click();
  await page.getByRole("button", { name: "Record in-person check" }).click();
  const dialog = page.getByRole("dialog", { name: "Record in-person check" });
  await expect(dialog.getByRole("radio", { name: "Failed" })).toBeVisible();
  await dialog.getByRole("radio", { name: "Passed" }).check();
  await dialog
    .getByRole("textbox", { name: "What was seen" })
    .fill("The advert is fitted and the car matches its photos.");
  await dialog.getByRole("button", { name: "Record", exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole("status").filter({ hasText: "Check passed" })).toBeVisible();
});

test("clearing a trip needs a decision note", async ({ page }, testInfo) => {
  await loginAsAdmin(page);
  await page.goto("/admin/compliance?kind=trips");

  // Fresh rich-seed stacks contain several flags. Each browser project owns a
  // different row so their state transitions cannot race with one another. The
  // dispute spec's drivers (driver01 Amina Bello, driver02 Chinedu Okafor) keep their
  // held trips: clearing one would leave mny08c with nothing to dispute.
  const projectRow = testInfo.project.name === "mobile-chrome" ? 1 : 0;
  await page
    .locator('main a[href^="/admin/compliance/trips/"]')
    .filter({ hasNotText: /Amina Bello|Chinedu Okafor/ })
    .nth(projectRow)
    .click();
  await page.getByRole("button", { name: "Clear trip" }).click();
  const dialog = page.getByRole("dialog", { name: /Clear/ });
  await dialog
    .getByRole("textbox", { name: "Decision note" })
    .fill("The route matches the delivery stops and the photos are clear.");
  await dialog.getByRole("button", { name: "Clear trip" }).click();
  await expect(dialog).toBeHidden();
  // The toast, not the next item's loading status.
  await expect(page.getByRole("status").filter({ hasText: "Trip cleared" })).toBeVisible();
});

test("Driver payouts has five tabs and lists what was paid", async ({ page }) => {
  await loginAsAdmin(page);
  await page.goto("/admin/finance/payouts");
  await expect(page.getByRole("heading", { name: "Driver payouts", exact: true })).toBeVisible();
  const tabs = page.getByRole("navigation", { name: "Driver payouts" });
  for (const tab of ["To pay", "Paid", "Problems", "Corrections", "Bank checks"])
    await expect(tabs.getByRole("link", { name: new RegExp(`^${tab}`) })).toBeVisible();
  await tabs.getByRole("link", { name: /^Paid/ }).click();
  await page.waitForURL("**tab=paid*");
  // Seeded payments the bank confirmed.
  await expect(
    page
      .getByRole("region", { name: "Paid" })
      .getByText(/₦[\d,]+/)
      // Each payment's trips stay folded until they are opened.
      .filter({ visible: true })
      .first(),
  ).toBeVisible();
});

test("weekly pay terms show what is paid and how to change it", async ({ page }) => {
  await loginAsAdmin(page);
  await openCampaign(page, "Marula Kitchens — Abuja Lunch Routes");
  await page
    .getByRole("navigation", { name: "Campaign" })
    .getByRole("link", { name: "Money" })
    .click();
  await page.waitForURL("**tab=money*");
  const terms = page.getByRole("region", { name: "Pay terms" });
  // The seed sets the pay once, so one line says it all; a second entry adds the history table.
  await expect(terms.getByText(/a week for 40 hours in the campaign area, since /)).toBeVisible();
  await terms.getByRole("button", { name: "Change pay terms" }).click();
  const change = page.getByRole("dialog", { name: "Change pay terms" });
  await expect(change.getByLabel("Weekly amount (₦)")).toBeVisible();
  await expect(change.getByRole("button", { name: "Save pay terms" })).toBeVisible();
});

test("Corrections offers a new correction and lists the orders", async ({ page }) => {
  await loginAsAdmin(page);
  await page.goto("/admin/finance/payouts?tab=corrections");
  // REQ-335: the seed no longer stages ₦0 correction orders, so the queue may start empty.
  await expect(page.getByRole("region", { name: "Corrections" })).toBeVisible();
  await page.getByRole("button", { name: "New correction" }).click();
  const create = page.getByRole("dialog", { name: "New correction" });
  await expect(create.getByRole("group", { name: "Driver" })).toBeVisible();
  await expect(create.getByLabel("Week")).toBeVisible();
  await expect(create.getByLabel("Reason")).toBeVisible();
});
