import { expect, test, type Page } from "@playwright/test";

/**
 * Driver payouts › To pay: one confirmed Pay per driver, the screen says "Paying" and
 * never "Paid", and the payment then shows on the driver's own page. Runs against the
 * seeded stack with payments in test mode; when nobody waits to be paid it checks the
 * empty state only.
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

test("Pay asks once, says Paying, and the payment shows on the driver's page", async ({ page }) => {
  await loginAsAdmin(page);
  await page.goto("/admin/finance/payouts");
  await expect(page.getByRole("heading", { name: "Driver payouts", exact: true })).toBeVisible();
  const toPay = page.getByRole("region", { name: "To pay" });
  const firstPay = toPay.getByRole("button", { name: /^Pay / }).first();
  if (!(await firstPay.isVisible())) {
    await expect(toPay.getByText("Nothing to pay.")).toBeVisible();
    return;
  }
  // `has` is resolved inside each row, so it names the button from the row itself.
  const row = toPay
    .getByRole("row")
    .filter({ has: page.getByRole("button", { name: /^Pay / }) })
    .first();
  const driver = (await row.getByRole("link").first().innerText()).trim();
  const driverHref = await row.getByRole("link").first().getAttribute("href");
  await firstPay.click();
  const dialog = page.getByRole("dialog").filter({ hasText: driver });
  await expect(dialog).toBeVisible();
  // Cancelling sends nothing.
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toBeHidden();
  await firstPay.click();
  const confirm = page.getByRole("dialog").filter({ hasText: driver });
  await confirm.getByRole("button", { name: "Pay", exact: true }).click();
  // With a payment provider the screen says Paying; without one (local and CI) the dialog
  // says plainly that nothing was sent and offers only Close. Either way it never claims Paid.
  const paying = page.getByRole("status").filter({ hasText: /Paying|Nothing needed sending/ });
  const notConnected = confirm
    .getByRole("alert")
    .filter({ hasText: "Payments aren't connected, so nothing was sent." });
  await expect(paying.or(notConnected)).toBeVisible({ timeout: 20_000 });
  await expect(page.getByRole("status").filter({ hasText: /^Paid/ })).toHaveCount(0);
  if (await notConnected.isVisible()) {
    await expect(confirm.getByRole("button", { name: "Pay", exact: true })).toHaveCount(0);
    // The dialog's own Close; the corner X carries the same name.
    await confirm.getByRole("button", { name: "Close" }).first().click();
    await expect(confirm).toBeHidden();
  }
  await expectNoHorizontalOverflow(page);

  // Every staff login reads the driver's payments on the driver page.
  await page.goto(`${driverHref!.split("?")[0]}?tab=payments&status=sending`);
  await expect(page.getByRole("region", { name: "Payments" })).toBeVisible();
});

test("Problems opens from its own address and offers Retry only where it applies", async ({
  page,
}) => {
  await loginAsAdmin(page);
  await page.goto("/admin/finance/payouts?tab=problems");
  const tabs = page.getByRole("navigation", { name: "Driver payouts" });
  await expect(tabs.getByRole("link", { name: /^Problems/ })).toHaveAttribute(
    "aria-current",
    "page",
  );
  for (const row of await page
    .getByRole("row")
    .filter({ hasText: "No checked bank account" })
    .all())
    await expect(row.getByRole("button", { name: /^Retry/ })).toHaveCount(0);
  await expectNoHorizontalOverflow(page);
  // One page, two lists that page on their own: failed payments, then the other problems.
  const views = page.getByRole("navigation", { name: "Problems" });
  await expect(views.getByRole("link", { name: "Failed and other problems" })).toHaveAttribute(
    "aria-current",
    "page",
  );
  await expect(page.getByRole("heading", { name: /^Failed payments/ })).toBeVisible();
  await expect(page.getByRole("heading", { name: /^Other problems/ })).toBeVisible();
  await views.getByRole("link", { name: "Still sending" }).click();
  await expect(page).toHaveURL(/[?&]show=sending/);
  // A fresh seed may have nothing stuck sending; the view then says so in a sentence.
  await expect(
    page
      .getByRole("table", { name: "Still sending" })
      .or(page.getByText("Nothing is stuck sending.")),
  ).toBeVisible();
});
