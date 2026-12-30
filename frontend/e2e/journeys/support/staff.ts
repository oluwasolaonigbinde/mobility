import { expect, type Page } from "@playwright/test";
import {
  acceptQuotation,
  agreeToEarlierStart,
  inDays,
  nigerianTime,
  payOnline,
  submitCampaign,
  type Campaign,
} from "./advertiser";
import { picture, type Driver } from "./driver";
import { act, type Company } from "./people";

/** What Terrax Media's staff do, each on the page where they do it. */

const campaignPage = (id: string, tab = "") => `/admin/campaigns/${id}${tab && `?tab=${tab}`}`;

/** Says yes to a fleet's bank account, or asks for other details. */
export async function checkFleetBank(page: Page, company: string, right: boolean) {
  await page.goto("/admin/finance/payouts?tab=bank-checks");
  const row = page.getByRole("region", { name: "Fleets" }).getByRole("row", { name: company });
  if (right)
    await act(row, "Check bank details", "Mark as checked", async (dialog) => {
      await dialog.getByRole("button", { name: "Show bank details" }).click();
      await dialog.getByLabel("Test-transfer reference").fill(`TEST ${company}`);
    });
  else await act(row, "Couldn't confirm", "Ask for other details");
  await expect(row).toBeHidden();
}

/** Approves the campaign, then its one artwork on the artwork's own page. */
export async function approveCampaign(page: Page, id: string) {
  await page.goto(campaignPage(id, "artwork"));
  await act(page, "Approve", "Approve");
  await page.getByRole("list", { name: "Artwork" }).getByRole("link", { name: "Review" }).click();
  await page.waitForURL("**/compliance/artwork/**");
  await act(page, "Approve", "Approve");
}

/** One line for the campaign and one for what is made, before VAT. */
export async function sendQuotation(page: Page, id: string, media: string, production: string) {
  await page.goto(campaignPage(id, "money"));
  await act(page, "Write quotation", "Send quotation", async (dialog) => {
    await dialog.getByLabel("Service").fill("Advert on cars");
    await dialog.getByLabel("Price each before VAT (₦)").fill(media);
    await dialog.getByLabel("What is made").fill("Printing and fitting");
    await dialog.getByLabel("Price before VAT (₦)", { exact: true }).fill(production);
  });
}

/** After the payment: what drivers may cost, what a car earns a week, and printing. */
export async function openForDrivers(page: Page, id: string, limit: string, weekly: string) {
  await page.goto(campaignPage(id, "money"));
  await act(page, "Approve funding", "Approve funding", async (dialog) => {
    await dialog.getByLabel("Driver pay limit (₦)").fill(limit);
    await dialog.getByLabel("Reason").fill("The invoice is paid");
  });
  // Pay terms start in the future, and no job can be offered before they do.
  const starts = Math.ceil((Date.now() + 10_000) / 60_000) * 60_000;
  await act(page, "Set pay terms", "Save pay terms", async (dialog) => {
    await dialog.getByLabel("Weekly amount (₦)").fill(weekly);
    await dialog.getByLabel("Starts").fill(nigerianTime(starts));
    await dialog.getByLabel("Reason").fill("The agreed weekly pay");
  });
  await page.goto(campaignPage(id));
  await act(page, "Start production", "Start production");
  await page.waitForTimeout(Math.max(0, starts - Date.now()));
}

/**
 * One waiting review, by the driver's name or the car's plate: approved, or sent back to
 * the driver for one paper.
 */
export async function review(
  page: Page,
  kind: "drivers" | "cars" | "installations",
  name: string,
  sendBack?: { paper: string; reason: string },
) {
  await page.goto(`/admin/compliance?kind=${kind}`);
  await page.getByRole("link", { name, exact: true }).click();
  await page.waitForURL(`**/compliance/${kind}/**`);
  if (kind !== "installations") await page.getByRole("button", { name: "Show documents" }).click();
  if (sendBack)
    return act(page, "Ask for changes", "Send to driver", async (dialog) => {
      await dialog.getByRole("checkbox", { name: sendBack.paper }).check();
      await dialog.getByLabel("Reason").selectOption({ label: sendBack.reason });
    });
  if (kind === "cars")
    for (const paper of ["Registration", "Insurance"])
      await page.getByLabel(`${paper} expires`).fill(inDays(365).slice(0, 10));
  await act(page, "Approve", "Approve");
}

/** Offers the campaign's job to the car with this plate. */
export async function offerJob(page: Page, id: string, plate: string) {
  await page.goto(`${campaignPage(id, "cars")}&find=1`);
  const row = page.getByRole("row", { name: plate });
  await act(row, "Offer a job", "Send offer", async (dialog) => {
    await dialog.getByLabel("Artwork").selectOption({ index: 1 });
    await dialog.getByLabel("Offer expires").fill(inDays(2));
  });
}

/** Approves the photos of a driver's fitted car, which starts the job by itself. */
export async function approveFitting(page: Page, id: string, driver: Driver) {
  await review(page, "installations", driver.name);
  await page.goto(campaignPage(id, "cars"));
  await expect(page.getByRole("row", { name: driver.plate })).toContainText("Running");
}

/**
 * A campaign from the advertiser's first form to being ready for cars, with every step on
 * the screen of whoever does it: approved, quoted (before VAT), accepted, paid by card,
 * funded, and printing without the day's wait. `total` is what the advertiser pays.
 */
export async function runPaidCampaign(
  advertiser: Page,
  staff: Page,
  who: Company,
  campaign: Campaign,
  price: { media: string; production: string; total: string; driverLimit: string; weekly: string },
): Promise<string> {
  const id = await submitCampaign(
    advertiser,
    campaign,
    await picture(advertiser, `${campaign.name} artwork`),
  );
  await approveCampaign(staff, id);
  await sendQuotation(staff, id, price.media, price.production);
  await acceptQuotation(advertiser, who.email, price.total);
  await payOnline(advertiser, price.total);
  await agreeToEarlierStart(advertiser, id);
  await openForDrivers(staff, id, price.driverLimit, price.weekly);
  return id;
}
