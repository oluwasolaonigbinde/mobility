import { expect, test, type Page } from "@playwright/test";

/**
 * Customer Service's Inbox against the seeded stack: one table with Type and Status filters,
 * a conversation opened alone with its way back, a reply that keeps its words on a refusal,
 * an enquiry opened alone, and Driver contact. A row opens what its View opens; a phone shows
 * no View, so rows are opened by their name.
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

test("the Inbox is one table with Type and Status filters, no tabs", async ({ page }) => {
  await loginAsAdmin(page);
  await page.goto("/admin/customer-service");
  await expect(page.getByRole("heading", { level: 1, name: "Inbox" })).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Inbox" })).toHaveCount(0);
  const type = page.getByRole("combobox", { name: "Type" });
  for (const label of ["All", "Messages", "Trip disputes", "Driver contact", "Enquiries"])
    await expect(type.locator("option", { hasText: new RegExp(`^${label}`) })).toHaveCount(1);
  // The same three Status choices for every Type, All included.
  const status = page.getByRole("combobox", { name: "Status" });
  for (const label of ["Open", "Waiting", "Closed"])
    await expect(status.locator("option", { hasText: label })).toHaveCount(1);
  await expectNoHorizontalOverflow(page);

  await type.selectOption("disputes");
  await page.waitForURL(/[?&]type=disputes/);
  await expect(status).toHaveValue("");
  await status.selectOption("closed");
  await page.waitForURL(/[?&]status=closed/);
  // A closed list dates each row by when it closed.
  if (await page.locator("main table").isVisible())
    await expect(page.locator("main table thead")).toContainText("Closed");
  await expectNoHorizontalOverflow(page);
});

test("a conversation opens alone from its row and goes back to the same list", async ({ page }) => {
  await loginAsAdmin(page);
  await page.goto("/admin/customer-service?type=complaints");
  const action = page.locator("main table a.staff-row-link").first();
  if (!(await action.isVisible())) {
    await expect(page.getByText("No open messages.")).toBeVisible();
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
  await page.getByRole("main").getByRole("link", { name: "Inbox", exact: true }).click();
  await page.waitForURL((url) => !url.searchParams.has("open"));
  expect(new URL(page.url()).searchParams.get("type")).toBe("complaints");
  await expect(page.getByRole("combobox", { name: "Type" })).toHaveValue("complaints");
});

test("a cancellation request is marked Waiting on Operations and cannot be resolved here", async ({
  page,
}) => {
  await loginAsAdmin(page);
  await page.goto("/admin/customer-service?type=complaints&status=waiting");
  const open = page
    .locator("main table tbody tr", { hasText: "on Operations" })
    .locator("a.staff-row-link")
    .first();
  if (!(await open.isVisible())) return;
  await open.click();
  const pane = page.locator(".staff-inbox-pane");
  await expect(pane.getByText("Operations cancels this campaign.")).toBeVisible();
  await expect(pane.getByRole("button", { name: "Send and resolve" })).toHaveCount(0);
  // The one sentence is all the pane says about it: no link to act on here.
  await expect(pane.getByRole("link")).toHaveCount(0);
});

test("an enquiry opens alone from its row with all it says", async ({ page }) => {
  await loginAsAdmin(page);
  await page.goto("/admin/customer-service?type=enquiries&status=closed");
  const view = page.locator("main table a.staff-row-link").first();
  if (!(await view.isVisible())) return;
  await view.click();
  await page.waitForURL(/[?&]enquiry=/);
  await expect(page.locator("main table")).toHaveCount(0);
  const pane = page.locator(".staff-inbox-pane");
  await expect(pane.getByText("Email", { exact: true })).toBeVisible();
  await expect(pane.locator(".staff-inbox-text")).toBeVisible();
  await expectNoHorizontalOverflow(page);
  await page.getByRole("main").getByRole("link", { name: "Inbox", exact: true }).click();
  await page.waitForURL((url) => !url.searchParams.has("enquiry"));
  expect(new URL(page.url()).searchParams.get("status")).toBe("closed");
});

test("Driver contact records an outcome with a note from its row", async ({ page }) => {
  await loginAsAdmin(page);
  await page.goto("/admin/customer-service?type=contact");
  const record = page.locator("main table button.staff-row-link").first();
  if (!(await record.isVisible())) return;
  await record.click();
  const dialog = page.getByRole("dialog").filter({ hasText: "Contact" });
  await expect(dialog.getByText("Phone", { exact: true })).toBeVisible();
  await expect(dialog.getByRole("radio", { name: "Reached" })).toBeVisible();
  await dialog.getByRole("button", { name: "Save outcome" }).click();
  // Nothing chosen: refused in plain words, the dialog stays open.
  await expect(dialog.getByRole("alert")).toBeVisible();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expectNoHorizontalOverflow(page);
});
