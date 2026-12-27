import { test, expect, type Page } from "@playwright/test";
import { execFileSync } from "node:child_process";
import path from "node:path";

/**
 * Operator workflows against the seeded real stack. Most checks are read-only;
 * the account-setup fixture performs controlled writes only after its helper
 * proves the isolated E2E configuration. Nothing here starts a job, reserves
 * money or records a production decision.
 */

async function loginAsAdmin(page: Page) {
  await page.goto("/login");
  await page.getByLabel("Email").fill("admin@demo.mobility.local");
  await page.getByLabel("Password").fill("DemoAdmin12345!");
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForURL("**/admin");
}

async function expectNoHorizontalOverflow(page: Page) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  );
  expect(overflow).toBeLessThanOrEqual(1);
}

/** Search a staff list by its labelled box; Enter submits and reloads the page. */
async function search(page: Page, label: string, value: string) {
  await page.locator("main").getByRole("searchbox", { name: label }).fill(value);
  await page.keyboard.press("Enter");
  await page.waitForURL(`**q=${encodeURIComponent(value)}*`);
}

function prepareApprovedApplicant(): { applicationId: string; applicantName: string } {
  const output = execFileSync(
    "docker",
    [
      "compose",
      "exec",
      "-T",
      "api",
      "python",
      "frontend/e2e/support/prepare-account-setup-application.py",
    ],
    {
      cwd: path.resolve(process.cwd(), ".."),
      encoding: "utf8",
      env: process.env,
    },
  );
  const result = output
    .trim()
    .split("\n")
    .findLast((line) => line.startsWith("{"));
  if (!result) throw new Error(`Account-setup fixture did not return JSON: ${output}`);
  return JSON.parse(result) as { applicationId: string; applicantName: string };
}

test("named search narrows the driver and car lists", async ({ page }) => {
  await loginAsAdmin(page);
  const main = page.locator("#main");

  await page.goto("/admin/drivers?status=on_a_job");
  await search(page, "Name, phone, email or fleet", "Tunde");
  await expect(main.getByRole("link", { name: "Tunde Adebayo" })).toBeVisible();
  await expect(main.getByText("Chinedu Okafor")).toHaveCount(0);
  await expectNoHorizontalOverflow(page);
  await main.getByRole("link", { name: "Tunde Adebayo" }).click();
  await page
    .getByRole("navigation", { name: "Driver" })
    .getByRole("link", { name: "Jobs" })
    .click();
  await page.waitForURL("**tab=jobs*");
  await expect(
    main.getByRole("link", { name: "Aster Vale Foods — Garki Deliveries" }),
  ).toBeVisible();
  await expectNoHorizontalOverflow(page);

  await page.goto("/admin/cars");
  await search(page, "Plate, make or model", "ABJ-603-MR");
  await expect(main.getByRole("link", { name: "ABJ-603-MR" })).toBeVisible();
  // Another seeded Abuja plate: a shared "ABJ" prefix must not match.
  await expect(main.getByText("ABJ-763-RS")).toHaveCount(0);
  await expectNoHorizontalOverflow(page);

  // Jobs: one car on one campaign, searched by driver.
  await page.goto("/admin/jobs");
  await search(page, "Driver, plate or campaign", "Tunde");
  await expect(main.getByRole("link", { name: "Tunde Adebayo" })).toBeVisible();
  await expect(main.getByText("Chinedu Okafor")).toHaveCount(0);
  await expectNoHorizontalOverflow(page);

  await page.goto("/admin/tracking");
  await expect(main.getByRole("heading", { level: 1, name: "Tracking" })).toBeVisible();
  await expectNoHorizontalOverflow(page);
});

test("a running job offers no second start", async ({ page }) => {
  await loginAsAdmin(page);
  await page.goto("/admin/drivers?status=on_a_job&q=Tunde");
  await page.getByRole("link", { name: "Tunde Adebayo" }).click();
  await page
    .getByRole("navigation", { name: "Driver" })
    .getByRole("link", { name: "Jobs" })
    .click();
  await page.waitForURL("**tab=jobs*");
  await expect(page.getByRole("button", { name: "Start job" })).toHaveCount(0);
  await page.getByRole("link", { name: "Aster Vale Foods — Garki Deliveries" }).click();
  await page.waitForURL("**tab=cars*");
  const row = page.getByRole("main").getByRole("row").filter({ hasText: "Tunde Adebayo" });
  await expect(row.getByText("Running", { exact: true })).toBeVisible();
  await expect(row.getByRole("button", { name: "Start job" })).toHaveCount(0);
  await expectNoHorizontalOverflow(page);
});

test("review and contact queues show recorded work and useful empty searches", async ({ page }) => {
  await loginAsAdmin(page);
  await page.goto("/admin/drivers");
  await expect(page.getByRole("link", { name: "Nneka Umeh" })).toBeVisible();
  // D114 applies eligible late uploads automatically; staff review only pay-changing flags.
  await page.goto("/admin/compliance?kind=trips");
  await expect(page.locator('main a[href^="/admin/compliance/trips/"]').first()).toBeVisible();
  await page.goto("/admin/customer-service?type=contact");
  await expect(page.locator("main table button.staff-row-link").first()).toBeVisible();
  await page.goto("/admin/drivers?status=on_a_job&q=NoSuchPerson");
  await expect(page.getByText('No match for "NoSuchPerson".')).toBeVisible();
  await expectNoHorizontalOverflow(page);
});

test("an approved driver with no setup link can be sent one from the Approved list", async ({
  page,
}) => {
  // The fixture writes an approved application with an invited user straight to the
  // database, so approval's own link send never runs: on a fresh stack no link exists
  // (Login "Not set up", button "Send link"). On a rerun the first run's link is out.
  const applicant = prepareApprovedApplicant();
  await loginAsAdmin(page);

  await page.goto(
    `/admin/drivers?status=approved&q=${encodeURIComponent(applicant.applicantName)}`,
  );
  const row = page.getByRole("row").filter({ hasText: applicant.applicantName });
  await expect(row).toContainText(/Not set up|Link sent|Link expired/);
  await row.getByRole("button", { name: /^(Send|Resend) link$/ }).click();
  const confirmation = page.getByRole("dialog", {
    name: new RegExp(`^Send a (new )?setup link to ${applicant.applicantName}\\?$`),
  });
  await confirmation.getByRole("button", { name: "Send link" }).click();
  await expect(confirmation).toBeHidden();
  await expect(page.getByRole("status")).toContainText(
    `Setup link sent to ${applicant.applicantName}`,
  );
  await expect(page).toHaveURL(/\/admin\/drivers\?status=approved/);
  await expect(row).toContainText("Link sent");
  await expect(row.getByRole("button", { name: "Resend link" })).toBeVisible();
});

test("To pay lists one row per driver with why it waits, and close-out shows once a campaign ends", async ({
  page,
}) => {
  await loginAsAdmin(page);

  await page.goto("/admin/finance/payouts");
  await expect(page.getByRole("heading", { name: "Driver payouts", exact: true })).toBeVisible();
  const toPay = page.getByRole("region", { name: "To pay" });
  await expect(
    toPay.getByRole("columnheader", { name: "Why" }).or(toPay.getByText("Nothing to pay.")),
  ).toBeVisible();
  // No payment runs: paying is one confirmed step.
  await expect(page.getByText(/payment run/i)).toHaveCount(0);
  await expectNoHorizontalOverflow(page);
  await page.goto("/admin/campaigns?status=active&q=Lunch");
  await page.getByRole("link", { name: "Marula Kitchens — Abuja Lunch Routes" }).click();
  await page
    .getByRole("navigation", { name: "Campaign" })
    .getByRole("link", { name: "Money" })
    .click();
  await page.waitForURL("**tab=money*");
  await expect(page.getByRole("region", { name: "Quotation" })).toBeVisible();
  // A running campaign has nothing to close out yet.
  await expect(page.getByRole("region", { name: "Close-out" })).toHaveCount(0);

  // A cancelled campaign closes out on its Money tab: what is refunded and each driver's pay.
  await page.goto("/admin/campaigns?status=cancelled&q=Lugbe");
  await page.getByRole("link", { name: "Marula Kitchens — Lugbe Lunch Collection" }).click();
  await page
    .getByRole("navigation", { name: "Campaign" })
    .getByRole("link", { name: "Money" })
    .click();
  await page.waitForURL("**tab=money*");
  const closeout = page.getByRole("region", { name: "Close-out" });
  await expect(closeout.getByText("Refund due")).toBeVisible();
  await expect(closeout.getByText("₦1,000,000.00")).toBeVisible();
  await expect(
    closeout
      .getByRole("table", { name: "Driver pay on this campaign" })
      .or(closeout.getByText("No driver pay on this campaign.")),
  ).toBeVisible();
  await expect(closeout.getByRole("button", { name: /complete|close campaign/i })).toHaveCount(0);
  await expectNoHorizontalOverflow(page);
});
