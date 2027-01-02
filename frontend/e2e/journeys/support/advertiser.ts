import { expect, type Page } from "@playwright/test";
import { now, pageSays } from "./people";
import { emailedLink } from "./system";

/** What an advertiser does: draw a campaign up, agree the price, pay. */

export type Campaign = {
  name: string;
  cars: number;
  budget: string;
  /** What the advertiser types, Nigeria time: 2027-01-04T08:00 */
  starts: string;
  ends: string;
};

/** A Nigeria time so many days from now, as a date-and-time field takes it. */
export const inDays = (days: number) => nigerianTime(Date.now() + days * 86_400_000);
const nigerianTime = (time: number) => new Date(time + 3_600_000).toISOString().slice(0, 16);

/**
 * Where the area drawn below is: about 5.5 km each way round the middle of the map,
 * which is Wuse. A trip that stays near it counts.
 */
export const AREA_MIDDLE = { latitude: 9.0643, longitude: 7.4913 };

/** The new-campaign form from start to "Submit for review". Returns the campaign's id. */
export async function submitCampaign(page: Page, campaign: Campaign, artwork: File) {
  await page.goto("/advertiser/campaigns/new");
  await page.getByLabel("Campaign name *").fill(campaign.name);
  await page.getByLabel("Starts, Nigeria time (WAT)").fill(campaign.starts);
  await page.getByLabel("Ends, Nigeria time (WAT)").fill(campaign.ends);
  await page.getByLabel(/^Total budget/).fill(campaign.budget);
  await page.getByRole("textbox", { name: "Number of cars" }).fill(String(campaign.cars));
  await page.getByRole("button", { name: "Save and continue" }).click();

  const map = page.getByTestId("zones-map").locator("canvas");
  await expect(map).toBeVisible();
  await page.getByRole("button", { name: "Draw area" }).click();
  const box = (await map.boundingBox())!;
  const corner = (x: number, y: number) =>
    map.click({ position: { x: box.width / 2 + x, y: box.height / 2 + y } });
  await corner(-150, -150);
  await corner(150, -150);
  await corner(150, 150);
  await corner(-150, 150);
  await corner(-150, -150);
  await page.getByLabel("Area name").fill("Wuse and round it");
  await page.getByRole("button", { name: "Save area" }).click();
  await expect(page.getByRole("button", { name: "Delete Wuse and round it" })).toBeVisible();
  await page.getByRole("button", { name: "Continue" }).click();

  await page.getByLabel("Artwork name *").fill(`${campaign.name} wrap`);
  await page.getByLabel(/^Artwork file/).setInputFiles(artwork);
  await expect(page.getByText("Uploaded")).toBeVisible({ timeout: 90_000 });
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByRole("button", { name: "Submit for review" }).click();
  await page.waitForURL(/\/advertiser\/campaigns\/[0-9a-f-]{36}(\?|$)/);
  return new URL(page.url()).pathname.split("/").at(-1)!;
}

type File = { name: string; mimeType: string; buffer: Buffer };

/** Opens the emailed quotation and accepts it, which shows the invoice for it. */
export async function acceptQuotation(page: Page, email: string, total: string) {
  await page.goto(await emailedLink(email, "Quotation ready for review"));
  const quotation = page.getByRole("region", { name: "Quotation" });
  await expect(quotation).toContainText(total);
  await quotation.getByRole("checkbox", { name: /^I reviewed the scope/ }).check();
  await quotation.getByRole("button", { name: "Accept quotation" }).click();
  await page.waitForURL("**/advertiser/billing/*/invoices/*");
  await expect(page.getByRole("main")).toContainText(total);
}

/** From an invoice's "Pay online" to Paystack's page for exactly this amount. */
export async function openCheckout(page: Page, total: string) {
  await page.getByRole("button", { name: "Pay online" }).click();
  await page.waitForURL("https://checkout.paystack.com/**");
  await expect(page.getByRole("heading", { name: `Pay NGN ${total}` })).toBeVisible();
}

/** Pays the invoice on the screen by card, on Paystack's page, until nothing is owed.
 *  `beforeReturning` runs while they are still there, when only the webhook has told Cardvert. */
export async function payOnline(page: Page, total: string, beforeReturning?: () => Promise<void>) {
  await openCheckout(page, total);
  await page.getByRole("button", { name: `Pay NGN ${total}` }).click();
  const back = page.getByRole("link", { name: "Return to the shop" });
  await expect(back).toBeVisible();
  await beforeReturning?.();
  await back.click();
  await page.waitForURL("/advertiser/billing?payment=confirmed");
  await expect(page.getByRole("status").filter({ hasText: "Payment confirmed" })).toBeVisible();
  await pageSays(page, "/advertiser/billing", (billing) =>
    now(billing.getByText("Nothing to pay right now.")).toBeVisible(),
  );
}

/** Lets printing start without the day's wait. */
export async function agreeToEarlierStart(page: Page, campaignId: string) {
  await page.goto(`/advertiser/campaigns/${campaignId}`);
  await page.getByRole("link", { name: "Start production early" }).click();
  const form = page.locator("#earlier-start");
  await form.getByRole("checkbox").check();
  await form.getByRole("button", { name: "Agree to an earlier production start" }).click();
  await expect(form).toBeHidden();
}
