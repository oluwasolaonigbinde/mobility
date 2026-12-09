import { test, expect, type Page } from "@playwright/test";

/**
 * REQ-358 B: a record's Back link returns to the page this tab came from, with its tab,
 * filters, search, page and scroll; opened by address it is the fixed list. Read-only
 * navigation on the seeded stack (every demo staff login is Super Admin).
 */

async function loginAsAdmin(page: Page) {
  await page.goto("/login");
  await page.getByLabel("Email").fill("admin@demo.mobility.local");
  await page.getByLabel("Password").fill("DemoAdmin12345!");
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForURL("**/admin");
}

const backLink = (page: Page) => page.getByRole("navigation", { name: "Back" }).getByRole("link");
const DRIVERS = "/admin/drivers?status=on_a_job&q=Emeka";
const CAMPAIGN = "Marula Kitchens — Abuja Lunch Routes";
const INVOICES = "/admin/finance/payments?tab=invoices";

/** The address bar's path and query, exactly as the browser has them. */
const here = (page: Page) => {
  const url = new URL(page.url());
  return url.pathname + url.search;
};
const trailKeys = (page: Page) =>
  page.evaluate(() => Object.keys(sessionStorage).filter((key) => key.startsWith("staff-trail:")));
const scrollY = (page: Page) => page.evaluate(() => Math.round(window.scrollY));

/** Invoices filtered by the list toolbar's plain GET form (a full page load). */
async function filteredInvoices(page: Page) {
  await page.goto(INVOICES);
  const form = page.getByRole("search", { name: "Find invoices" });
  await form.getByRole("searchbox", { name: "Invoice, company or campaign" }).fill(CAMPAIGN);
  await form.getByRole("button", { name: "Search" }).click();
  await page.waitForURL((url) => url.searchParams.get("q") === CAMPAIGN);
  await expect(
    page.getByRole("region", { name: "Invoices" }).getByRole("link").first(),
  ).toBeVisible();
  return here(page);
}

/**
 * Opens the campaign's Money tab from its invoice row. The row opens that invoice's pop-up;
 * closing it leaves the Money tab itself in the address.
 */
async function openInvoiceCampaign(page: Page) {
  await page.getByRole("region", { name: "Invoices" }).getByRole("link").first().click();
  await page.waitForURL(/\/admin\/campaigns\/[^/?]+\?tab=money&invoice=[^&]+$/);
  const invoice = page.getByRole("dialog");
  await expect(invoice).toBeVisible();
  await invoice.getByRole("button", { name: "Close" }).first().click();
  await expect(invoice).toBeHidden();
  await expect(page).toHaveURL(/\/admin\/campaigns\/[^/?]+\?tab=money$/);
  await expect(page.getByRole("heading", { name: CAMPAIGN })).toBeVisible();
}

test("Back walks list → driver Jobs → campaign home again, keeping each page's query", async ({
  page,
}) => {
  await loginAsAdmin(page);
  await page.goto(DRIVERS);
  await page.getByRole("main").getByRole("link", { name: "Emeka Nwankwo" }).first().click();
  await expect(page.getByRole("heading", { name: "Emeka Nwankwo" })).toBeVisible();
  await page
    .getByRole("navigation", { name: "Driver" })
    .getByRole("link", { name: "Jobs" })
    .click();
  await page.waitForURL("**tab=jobs*");
  await page
    .getByRole("region", { name: "Jobs" })
    .getByRole("link", { name: CAMPAIGN })
    .first()
    .click();
  await page.waitForURL("**/admin/campaigns/**");
  await expect(page.getByRole("heading", { name: CAMPAIGN })).toBeVisible();

  // The browser's own Back and Forward don't change where the Back link leads.
  await page.goBack();
  await page.waitForURL("**/admin/drivers/**tab=jobs*");
  await page.goForward();
  await page.waitForURL("**/admin/campaigns/**");

  await expect(backLink(page)).toHaveText("Emeka Nwankwo");
  await expect(backLink(page)).toHaveAttribute("href", /\/admin\/drivers\/[^?]+\?tab=jobs$/);
  await backLink(page).click();
  await page.waitForURL("**/admin/drivers/**tab=jobs*");
  await expect(page.getByRole("region", { name: "Jobs" })).toBeVisible();

  // The driver's own origin, not the campaign it came back from: repeated Back walks home.
  await expect(backLink(page)).toHaveText("Drivers");
  await expect(backLink(page)).toHaveAttribute("href", DRIVERS);

  // Browser Back and Forward after a Back link click: each entry keeps its own origin.
  await page.goBack();
  await page.waitForURL("**/admin/campaigns/**");
  await expect(backLink(page)).toHaveText("Emeka Nwankwo");
  await page.goForward();
  await page.waitForURL("**/admin/drivers/**tab=jobs*");
  await expect(backLink(page)).toHaveText("Drivers");
  await expect(backLink(page)).toHaveAttribute("href", DRIVERS);

  await backLink(page).click();
  await page.waitForURL((url) => url.pathname + url.search === DRIVERS);
});

test("filtered Invoices → campaign Money → Cars → driver Jobs → same campaign, then Back three times", async ({
  page,
}) => {
  await loginAsAdmin(page);
  // A short window, so the list scrolls even with the seed's few rows.
  const size = page.viewportSize()!;
  await page.setViewportSize({ width: size.width, height: 360 });
  const filtered = await filteredInvoices(page);

  // Page 2 of the filtered list when the seed fills one (it holds few invoices).
  const next = page.getByRole("navigation", { name: "Pagination" }).getByRole("link", {
    name: /Next/,
  });
  let start = filtered;
  if (await next.isVisible()) {
    await next.click();
    await page.waitForURL(/offset=25/);
    start = here(page);
  }
  const row = page.getByRole("region", { name: "Invoices" }).getByRole("link").first();
  await row.evaluate((link) => link.scrollIntoView({ block: "center" }));
  const saved = await scrollY(page);
  expect(saved).toBeGreaterThan(0);
  await page.waitForTimeout(400); // the scroll is saved as the person scrolls

  await openInvoiceCampaign(page);
  await expect(backLink(page)).toHaveText("Advertiser payments");
  await expect(backLink(page)).toHaveAttribute("href", start);

  await page
    .getByRole("navigation", { name: "Campaign" })
    .getByRole("link", { name: "Cars" })
    .click();
  await page.waitForURL(/\?tab=cars$/);
  const cars = here(page);
  // A tab is the same page: Back still leads to the list.
  await expect(backLink(page)).toHaveText("Advertiser payments");

  await page.getByRole("main").getByRole("link", { name: "Emeka Nwankwo" }).first().click();
  await page.waitForURL("**/admin/drivers/**tab=jobs*");
  const jobs = here(page);
  await page
    .getByRole("region", { name: "Jobs" })
    .getByRole("link", { name: CAMPAIGN })
    .first()
    .click();
  await page.waitForURL((url) => url.pathname === new URL(cars, page.url()).pathname);

  await expect(backLink(page)).toHaveText("Emeka Nwankwo");
  await expect(backLink(page)).toHaveAttribute("href", jobs);
  const historyId = () =>
    page.evaluate(() => (history.state as Record<string, unknown> | null)?.__staffTrail);
  const second = await historyId();

  // A jump from the browser's history menu straight to the first Cars visit: the same
  // address, but the other entry, so Back is that visit's own origin.
  await page.evaluate(() => history.go(-2));
  await expect(backLink(page)).toHaveText("Advertiser payments");
  await expect(backLink(page)).toHaveAttribute("href", start);
  expect(here(page)).toBe(cars);
  const first = await historyId();
  expect(first).toBeTruthy();
  expect(first).not.toBe(second);
  // A scroll save there keeps each entry's own id.
  await page.evaluate(() => window.scrollBy(0, 40));
  await page.waitForTimeout(400);
  expect(await historyId()).toBe(first);
  await page.evaluate(() => history.go(2));
  await expect(backLink(page)).toHaveText("Emeka Nwankwo");
  await expect(backLink(page)).toHaveAttribute("href", jobs);
  expect(await historyId()).toBe(second);

  await backLink(page).click();
  await page.waitForURL((url) => url.pathname + url.search === jobs);

  await expect(backLink(page)).toHaveText(CAMPAIGN);
  await expect(backLink(page)).toHaveAttribute("href", cars);
  await backLink(page).click();
  await page.waitForURL((url) => url.pathname + url.search === cars);

  await expect(backLink(page)).toHaveText("Advertiser payments");
  await expect(backLink(page)).toHaveAttribute("href", start);
  await backLink(page).click();
  await page.waitForURL((url) => url.pathname + url.search === start);
  await expect(
    page.getByRole("search", { name: "Find invoices" }).getByRole("searchbox"),
  ).toHaveValue(CAMPAIGN);
  // Back where the person was on the list.
  await expect.poll(() => scrollY(page)).toBeGreaterThanOrEqual(saved - 2);
  expect(await scrollY(page)).toBeLessThanOrEqual(saved + 2);
});

test("browser Back and Forward after a GET filter change keep the filtered list as Back", async ({
  page,
}) => {
  await loginAsAdmin(page);
  const filtered = await filteredInvoices(page);
  await openInvoiceCampaign(page);
  await expect(backLink(page)).toHaveAttribute("href", filtered);

  // Back to the filtered list, then the unfiltered one (another document), and forward again.
  await page.goBack();
  await page.waitForURL((url) => url.pathname + url.search === filtered);
  await page.goBack();
  await page.waitForURL((url) => url.searchParams.get("q") === null);
  await page.goForward();
  await page.waitForURL((url) => url.pathname + url.search === filtered);
  await page.goForward();
  await page.waitForURL(/\/admin\/campaigns\/[^/?]+\?tab=money$/);
  await expect(backLink(page)).toHaveText("Advertiser payments");
  await expect(backLink(page)).toHaveAttribute("href", filtered);
});

test("a reload keeps Back; a pasted address in the same tab has the fixed list", async ({
  page,
}) => {
  await loginAsAdmin(page);
  await page.goto(DRIVERS);
  await page.getByRole("main").getByRole("link", { name: "Emeka Nwankwo" }).first().click();
  await expect(page.getByRole("heading", { name: "Emeka Nwankwo" })).toBeVisible();
  const driver = here(page);
  await expect(backLink(page)).toHaveText("Drivers");
  await expect(backLink(page)).toHaveAttribute("href", DRIVERS);

  await page.reload();
  await expect(page.getByRole("heading", { name: "Emeka Nwankwo" })).toBeVisible();
  await expect(backLink(page)).toHaveAttribute("href", DRIVERS);

  // Typed or pasted into this tab's address bar: a fresh load with no referrer.
  await page.goto("/admin/drivers");
  await page.goto(driver);
  await expect(page.getByRole("heading", { name: "Emeka Nwankwo" })).toBeVisible();
  await expect(backLink(page)).toHaveText("Drivers");
  await expect(backLink(page)).toHaveAttribute("href", "/admin/drivers");
});

test("a record opened by address has its fixed list as Back", async ({ page }) => {
  await loginAsAdmin(page);
  await page.goto(DRIVERS);
  const href = await page
    .getByRole("main")
    .getByRole("link", { name: "Emeka Nwankwo" })
    .first()
    .getAttribute("href");
  // A new tab: nothing to go back to there.
  const tab = await page.context().newPage();
  await tab.goto(href!);
  await expect(tab.getByRole("heading", { name: "Emeka Nwankwo" })).toBeVisible();
  await expect(backLink(tab)).toHaveText("Drivers");
  await expect(backLink(tab)).toHaveAttribute("href", "/admin/drivers");
  await tab.close();
});

test("sign-out forgets the trail and a second sign-in in the same tab starts a new one", async ({
  page,
}, testInfo) => {
  test.skip(
    testInfo.project.name !== "chromium",
    "the account menu with Sign out is in the desktop rail",
  );
  await loginAsAdmin(page);
  await page.goto(DRIVERS);
  await page.getByRole("main").getByRole("link", { name: "Emeka Nwankwo" }).first().click();
  await expect(backLink(page)).toHaveAttribute("href", DRIVERS);
  const driver = here(page);
  const [first] = await trailKeys(page);
  expect(first).toBeTruthy();

  await page
    .getByRole("complementary", { name: "Workspace" })
    .locator('button[aria-haspopup="menu"]')
    .last()
    .click();
  await page.getByRole("menuitem", { name: "Sign out", exact: true }).click();
  await page.waitForURL("**/login");
  expect(await trailKeys(page)).toEqual([]);

  await page.getByLabel("Email").fill("admin@demo.mobility.local");
  await page.getByLabel("Password").fill("DemoAdmin12345!");
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForURL("**/admin");
  // The new trail is written once the page has loaded, a moment after the address changes.
  await expect.poll(() => trailKeys(page)).toHaveLength(1);
  const keys = await trailKeys(page);
  expect(keys[0]).not.toBe(first);

  // Nothing from the first sign-in leads anywhere: a record opened here has its fixed list.
  await page.goto(driver);
  await expect(backLink(page)).toHaveAttribute("href", "/admin/drivers");

  // Signed in again without signing out (another login in this tab): a new key again.
  await page.context().clearCookies();
  await loginAsAdmin(page);
  await expect
    .poll(async () => (await trailKeys(page)).filter((key) => key !== keys[0]))
    .toHaveLength(1);
  const again = await trailKeys(page);
  expect(again).toHaveLength(1);
  expect(again[0]).not.toBe(keys[0]);
});
