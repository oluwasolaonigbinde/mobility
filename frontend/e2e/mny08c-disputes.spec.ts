import { expect, test, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { psql } from "./support/campaign-fixture";

async function login(page: Page, email: string, password: string, destination: string) {
  await page.goto("/login");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForURL(`**/${destination}`);
}

async function disputableSeedHold(page: Page): Promise<{ id: string; tripId: string }> {
  const cookieName = process.env.SESSION_COOKIE_NAME ?? "mobility_session";
  const session = (await page.context().cookies()).find((cookie) => cookie.name === cookieName);
  expect(session, `login must set the ${cookieName} session cookie`).toBeTruthy();
  const apiBase = process.env.E2E_API_BASE_URL ?? "http://localhost:8000";
  const response = await page.request.get(`${apiBase}/api/v1/driver/fraud-holds`, {
    headers: { Authorization: `Bearer ${session!.value}` },
  });
  expect(response.ok(), "the deterministic rich-seed hold fixture must be readable").toBe(true);
  const payload = (await response.json()) as {
    items: Array<{
      id: string;
      trip_session_id: string;
      public_status: string;
      dispute: object | null;
    }>;
  };
  const hold = payload.items.find(
    (item) => item.public_status !== "review_cleared" && item.dispute === null,
  );
  if (!hold) throw new Error("The deterministic project driver has no disputable held trip");
  return { id: hold.id, tripId: hold.trip_session_id };
}

test("driver dispute and staff reply persist across the isolated cross-role flow", async ({
  page,
}, testInfo) => {
  const driver =
    testInfo.project.name === "mobile-chrome"
      ? { email: "driver02@demo.mobility.local", password: "DemoDriver02Pass!" }
      : { email: "driver01@demo.mobility.local", password: "DemoDriver01Pass!" };
  await login(page, driver.email, driver.password, "driver");
  const seedHold = await disputableSeedHold(page);
  const tripUrl = `/driver/earnings/trips/${seedHold.tripId}`;
  const message = `Please review the MNY-08C ${testInfo.project.name} route fixture ${randomUUID()}.`;
  try {
    await page.goto(tripUrl);
    const hold = page.getByTestId(`driver-fraud-hold-${seedHold.id}`);
    await expect(hold.getByRole("button", { name: "Send dispute" })).toBeVisible();

    await hold.getByLabel("What happened on this trip?").fill(message);
    await hold.getByRole("button", { name: "Send dispute" }).click();
    await expect(hold.getByText(message)).toBeVisible();
    await expect(hold.getByText("Waiting for a reply")).toBeVisible();
    await expect(hold).not.toContainText(/Why this trip was flagged|fingerprint|matched trip/i);

    await page.context().clearCookies();
    await login(page, "admin@demo.mobility.local", "DemoAdmin12345!", "admin");
    // Customer Service finds the dispute in the Inbox and opens its trip review (View).
    await page.goto("/admin/customer-service?type=disputes");
    await page
      .locator(`main a[href="/admin/compliance/trips/${seedHold.id}"]`, { hasText: "View" })
      .first()
      .click();
    await page.waitForURL(`**/admin/compliance/trips/${seedHold.id}`);
    const dispute = page.getByRole("region", { name: "Driver's dispute" });
    await expect(dispute).toBeVisible();
    const reply = "We reviewed your route details and recorded the outcome.";
    await dispute.getByRole("button", { name: "Reply" }).click();
    const dialog = page.getByRole("dialog", { name: "Reply to driver" });
    await dialog.getByRole("textbox", { name: "Reply" }).fill(reply);
    await dialog.getByRole("button", { name: "Send reply" }).click();
    await expect(dialog).toBeHidden();
    await expect(dispute.getByText(`Reply: ${reply}`)).toBeVisible();

    await page.context().clearCookies();
    await login(page, driver.email, driver.password, "driver");
    await page.goto(tripUrl);
    const reloadedHold = page.getByTestId(`driver-fraud-hold-${seedHold.id}`);
    await expect(reloadedHold.getByText(message)).toBeVisible();
    await expect(reloadedHold.getByText(reply)).toBeVisible();
    await expect(reloadedHold.getByText("Replied", { exact: true })).toBeVisible();
    await expect(reloadedHold).not.toContainText(
      /Why this trip was flagged|fingerprint|matched trip/i,
    );
  } finally {
    // Release only this attempt's dispute; immutable notices and audit evidence remain.
    psql(
      `
WITH fixture AS (
  SELECT id FROM fraud_disputes
  WHERE fraud_flag_id = :'flag_id'::uuid AND message = :'message'
)
DELETE FROM fraud_disputes WHERE id IN (SELECT id FROM fixture);
`,
      { flag_id: seedHold.id, message },
    );
  }
});
