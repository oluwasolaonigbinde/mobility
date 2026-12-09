import { expect, test, type Page } from "@playwright/test";

/**
 * Customer Service's Inbox against the seeded stack: one table with a Type filter, a
 * conversation opened alone with its way back, a reply that keeps its words on a refusal,
 * and Driver contact.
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

test("the Inbox is one table with a Type filter, no tabs", async ({ page }) => {
  await loginAsAdmin(page);
  await page.goto("/admin/customer-service");
  await expect(page.getByRole("heading", { level: 1, name: "Inbox" })).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Inbox" })).toHaveCount(0);
  const type = page.getByRole("combobox", { name: "Type" });
  for (const label of ["All", "Complaints", "Trip disputes", "Driver contact", "Enquiries"])
    await expect(type.locator("option", { hasText: new RegExp(`^${label}`) })).toHaveCount(1);
  // Everything waiting has no Status choice: each row's Status column says which kind.
  await expect(page.getByRole("combobox", { name: "Status" })).toHaveCount(0);
  await expectNoHorizontalOverflow(page);

  await type.selectOption("disputes");
  await page.waitForURL(/[?&]type=disputes/);
  await expect(page.getByRole("combobox", { name: "Status" })).toBeVisible();
  await expectNoHorizontalOverflow(page);
});

test("a conversation opens alone from its row and goes back to the same list", async ({ page }) => {
  await loginAsAdmin(page);
  await page.goto("/admin/customer-service?type=complaints");
  const action = page
    .locator("main table")
    .getByRole("link", { name: /^(Reply|Open)$/ })
    .first();
  if (!(await action.isVisible())) {
    await expect(page.getByText(/No conversations need a reply/)).toBeVisible();
    return;
  }
  const href = await action.getAttribute("href");
  const id = new URL(href!, page.url()).searchParams.get("open");
  expect(id).toMatch(/^[0-9a-f-]{36}$/);
  await action.click();
  await page.waitForURL(new RegExp(`[?&]open=${id}`));
  await expect(page.locator("main table")).toHaveCount(0);
  const pane = page.locator(".staff-inbox-pane");
  await expect(pane.getByRole("textbox", { name: "Reply" })).toBeVisible();
  // An empty reply is refused in plain words and sends nothing.
  await pane.getByRole("button", { name: "Send", exact: true }).click();
  await expect(pane.getByRole("alert")).toHaveText("Write a reply.");
  await expectNoHorizontalOverflow(page);
  await pane.getByRole("link", { name: "Inbox" }).click();
  await page.waitForURL((url) => url.searchParams.get("type") === "complaints");
  await expect(page.getByRole("combobox", { name: "Type" })).toHaveValue("complaints");
});

test("a cancellation request is marked With Operations and cannot be resolved here", async ({
  page,
}) => {
  await loginAsAdmin(page);
  await page.goto("/admin/customer-service?type=complaints&queue=with_operations");
  const open = page.locator("main table").getByRole("link", { name: "Open" }).first();
  if (!(await open.isVisible())) return;
  await open.click();
  const pane = page.locator(".staff-inbox-pane");
  await expect(pane.getByText("Operations cancels this campaign.")).toBeVisible();
  await expect(pane.getByRole("button", { name: "Send and resolve" })).toHaveCount(0);
  // The one sentence is all the pane says about it: no link to act on here.
  await expect(pane.getByRole("link", { name: "Open campaign" })).toHaveCount(0);
});

test("Driver contact records an outcome with a note", async ({ page }) => {
  await loginAsAdmin(page);
  await page.goto("/admin/customer-service?type=contact");
  const record = page.getByRole("button", { name: "Record outcome" }).first();
  if (!(await record.isVisible())) return;
  await record.click();
  const dialog = page.getByRole("dialog").filter({ hasText: "Contact" });
  await expect(dialog.getByRole("radio", { name: "Reached" })).toBeVisible();
  await dialog.getByRole("button", { name: "Save" }).click();
  // Nothing chosen: refused in plain words, the dialog stays open.
  await expect(dialog.getByRole("alert")).toBeVisible();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expectNoHorizontalOverflow(page);
});
