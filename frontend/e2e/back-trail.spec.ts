import { test, expect, type Page } from "@playwright/test";

/**
 * REQ-358 B: a record's Back link returns to the page this tab came from, with its tab,
 * filters and search; opened by address it is the fixed list. Read-only navigation on the
 * seeded stack (every demo staff login is Super Admin).
 */

async function loginAsAdmin(page: Page) {
  await page.goto("/login");
  await page.getByLabel("Email").fill("admin@demo.mobility.local");
  await page.getByLabel("Password").fill("DemoAdmin12345!");
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForURL("**/admin");
}

const backLink = (page: Page) => page.getByRole("navigation", { name: "Back" }).getByRole("link");
const DRIVERS = "/admin/drivers?tab=on_a_job&q=Emeka";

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
    .getByRole("link", { name: "Marula Kitchens — Abuja Lunch Routes" })
    .first()
    .click();
  await page.waitForURL("**/admin/campaigns/**");
  await expect(
    page.getByRole("heading", { name: "Marula Kitchens — Abuja Lunch Routes" }),
  ).toBeVisible();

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
  await backLink(page).click();
  await page.waitForURL((url) => url.pathname + url.search === DRIVERS);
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
