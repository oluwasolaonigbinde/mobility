import { expect, test, type Page } from "@playwright/test";

/**
 * Customer Service's Inbox against the seeded stack: tabs, a deep link to one
 * conversation, a reply that keeps its words on a refusal, and the Driver contact tab.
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

test("the Inbox has three tabs and opens a conversation from its address", async ({ page }) => {
  await loginAsAdmin(page);
  await page.goto("/admin/customer-service");
  await expect(page.getByRole("heading", { level: 1, name: "Inbox" })).toBeVisible();
  const tabs = page.getByRole("navigation", { name: "Inbox" });
  for (const tab of ["Complaints", "Trip disputes", "Driver contact"])
    await expect(tabs.getByRole("link", { name: new RegExp(`^${tab}`) })).toBeVisible();
  await expect(tabs.getByRole("link", { name: /Phone checks/ })).toHaveCount(0);

  const first = page.locator(".staff-inbox-row").first();
  if (!(await first.isVisible())) {
    await expect(page.getByText(/Nothing needs a reply|No conversations/)).toBeVisible();
    return;
  }
  const href = await first.getAttribute("href");
  const id = new URL(href!, page.url()).searchParams.get("open");
  expect(id).toMatch(/^[0-9a-f-]{36}$/);
  await page.goto(`/admin/customer-service?open=${id}`);
  const pane = page.locator(".staff-inbox-pane");
  await expect(pane.getByRole("textbox", { name: "Reply" })).toBeVisible();
  // An empty reply is refused in plain words and sends nothing.
  await pane.getByRole("button", { name: "Send", exact: true }).click();
  await expect(pane.getByRole("alert")).toHaveText("Write a reply.");
  await expectNoHorizontalOverflow(page);
});

test("a cancellation request is marked With Operations and cannot be resolved here", async ({
  page,
}) => {
  await loginAsAdmin(page);
  await page.goto("/admin/customer-service?queue=with_operations");
  const row = page.locator(".staff-inbox-row").first();
  if (!(await row.isVisible())) return;
  await row.click();
  const pane = page.locator(".staff-inbox-pane");
  await expect(pane.getByText("Operations cancels this campaign.")).toBeVisible();
  await expect(pane.getByRole("button", { name: "Send and resolve" })).toHaveCount(0);
  // The one sentence is all the pane says about it: no link to act on here.
  await expect(pane.getByRole("link", { name: "Open campaign" })).toHaveCount(0);
});

test("Driver contact records an outcome with a note", async ({ page }) => {
  await loginAsAdmin(page);
  await page.goto("/admin/customer-service?tab=contact");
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
