import { chromium, expect, test, type Page } from "@playwright/test";
import { endTrip } from "../../support/end-trip";
import { AREA_MIDDLE } from "./advertiser";
import { choosePassword, fillBankAccount, signIn, type Person } from "./people";
import { emailedLink, read, type Account } from "./system";

/** What a driver does: apply, set up the login, drive. */

export type Driver = Person & { nin: string; plate: string };

/** A different picture for every paper and photo: the words on it say what it is. */
export async function picture(page: Page, words: string) {
  const sheet = await page.context().newPage();
  await sheet.setViewportSize({ width: 1200, height: 900 });
  await sheet.setContent(
    `<body style="margin:0;display:grid;place-items:center;height:100vh;font:700 72px sans-serif;
      background:repeating-linear-gradient(45deg,#dfe8f0 0 40px,#c4d3e0 40px 80px)">
      <p style="background:#fff;padding:40px;text-align:center"></p></body>`,
  );
  await sheet.locator("p").evaluate((node, text) => (node.textContent = text), words);
  const buffer = await sheet.screenshot({ type: "jpeg" });
  await sheet.close();
  return {
    name: `${words.toLowerCase().replaceAll(/[^a-z0-9]+/g, "-")}.jpg`,
    mimeType: "image/jpeg",
    buffer,
  };
}

/** Step 1 of Apply, on whatever address the driver was given, up to the emailed link. */
export async function startApplication(page: Page, driver: Driver, address = "/apply") {
  await page.goto(address);
  await page.getByLabel("Full name").fill(driver.name);
  await page.getByLabel("Email").fill(driver.email);
  await page.getByLabel("Wuse", { exact: true }).check();
  await page.getByRole("button", { name: "Send application" }).click();
  await expect(page.getByRole("heading", { name: "Check your email" })).toBeVisible();
  return emailedLink(driver.email, "application");
}

/** Step 2: who the driver is. A fleet's driver has no account to give. */
export async function sendDetails(page: Page, driver: Driver, account?: Account) {
  await page.getByLabel("NIN (11 digits)").fill(driver.nin);
  if (account) await fillBankAccount(page, account, "This is me");
  await page
    .getByLabel("Driving licence")
    .setInputFiles(await picture(page, `${driver.name} licence`));
  await page
    .getByLabel("Photo of you")
    .setInputFiles(await picture(page, `${driver.name} portrait`));
  await page.getByLabel("I agree").check();
  await page.getByRole("button", { name: "Send my details" }).click();
  await expect(page.getByLabel("Plate number")).toBeVisible({ timeout: 90_000 });
}

/** Step 3: the car and its papers. `note` makes the papers new ones. */
export async function sendCar(page: Page, driver: Driver, note = "") {
  await page.getByLabel("Plate number").fill(driver.plate);
  await page.getByLabel("Year (2010 or newer)").fill("2018");
  await page.getByLabel("Make (optional)").fill("Toyota");
  await page.getByLabel("Model (optional)").fill("Corolla");
  await page
    .getByLabel("Registration papers")
    .setInputFiles(await picture(page, `${driver.plate} registration ${note}`));
  await page
    .getByLabel("Insurance certificate")
    .setInputFiles(await picture(page, `${driver.plate} insurance ${note}`));
  await page
    .getByLabel("Photo of the car")
    .setInputFiles(await picture(page, `${driver.plate} car ${note}`));
  await page.getByRole("button", { name: "Send my car" }).click();
  await expect(page.getByText("We’ll email you when we’ve finished.")).toBeVisible({
    timeout: 90_000,
  });
}

/** The approved driver's emailed link, up to their own password. */
export async function setUpLogin(page: Page, driver: Driver) {
  await choosePassword(page, await emailedLink(driver.email, "account"), driver.password);
}

/**
 * Cardvert as the driver installed it: an app window of its own, because a trip does not
 * start in a browser tab. Close its context when the driver is done with it.
 */
export async function openApp(driver: Driver): Promise<Page> {
  const { baseURL, launchOptions } = test.info().project.use;
  const phone = await chromium.launchPersistentContext("", {
    channel: "chromium", // the whole browser; the small headless one has no app windows
    args: [...(launchOptions?.args ?? []), `--app=${baseURL}/login`],
    baseURL,
    permissions: ["geolocation", "screen-wake-lock"],
    geolocation: { ...AREA_MIDDLE, accuracy: 8 },
  });
  const app = phone.pages()[0] ?? (await phone.waitForEvent("page"));
  await signIn(app, driver, "/driver");
  return app;
}

/** Takes the one job on offer. */
export async function acceptOffer(app: Page) {
  await app.goto("/driver/assignments");
  await app.getByRole("button", { name: "Accept offer" }).click();
  await expect(app.getByRole("region", { name: "Offers" })).toBeHidden();
}

/** The five photos after the fitting; `design` answers which one is on the car, when asked. */
export async function sendFittingPhotos(app: Page, driver: Driver, design?: string) {
  await app.goto("/driver/assignments");
  const open = app.getByRole("button", { name: "Send photos after the fitting" });
  const send = app.getByRole("button", { name: "Send installation photos" });
  await expect(open.or(send)).toBeVisible();
  if (await open.isVisible()) await open.click();
  for (const view of ["Front", "Back", "Left side", "Right side", "Close-up of the advert"])
    await app
      .getByLabel(view, { exact: true })
      .setInputFiles(await picture(app, `${driver.plate} ${view} ${design ?? ""}`));
  if (design) await app.getByLabel(design).check();
  await send.click();
  await expect(app.getByText("Terrax Media is checking your photos.")).toBeVisible({
    timeout: 120_000,
  });
}

/**
 * Drives inside the campaign's area: about 50 m every 10 seconds, as fast as town traffic,
 * so many times. `lane` keeps two cars apart.
 */
export async function driveTrip(app: Page, steps = 12, lane = 0) {
  const at = (step: number) =>
    app.context().setGeolocation({
      latitude: AREA_MIDDLE.latitude + step * 0.00045,
      longitude: AREA_MIDDLE.longitude + lane * 0.002,
      accuracy: 8,
    });
  await at(0);
  await app.goto("/driver/track");
  await app.getByRole("button", { name: "Start trip" }).click();
  await expect(app.getByRole("button", { name: "End trip" })).toBeEnabled();
  for (let step = 1; step <= steps; step += 1) {
    await app.waitForTimeout(10_000);
    await at(step);
  }
  await app.waitForTimeout(1_000);
  await endTrip(app);
  await expect(app.getByRole("button", { name: "Start trip" })).toBeVisible({ timeout: 60_000 });
}

/**
 * The whole seconds each of the driver's trips has to be paid for, worked out here from the
 * positions the server took: from the first to the last, every one being good, moving and
 * inside the area. Oldest first.
 */
export function drivenSeconds(driver: Driver): number[] {
  return read<{ first: number; last: number }>(
    `SELECT extract(epoch FROM min(p.recorded_at) - t.started_at)::float8 AS first,
            extract(epoch FROM max(p.recorded_at) - t.started_at)::float8 AS last
       FROM trip_sessions t
       JOIN location_pings p ON p.trip_session_id = t.id
       JOIN driver_profiles d ON d.id = t.driver_profile_id
       JOIN users u ON u.id = d.user_id
      WHERE u.email = '${driver.email}' GROUP BY t.id ORDER BY t.started_at`,
  ).map(({ first, last }) => Math.floor(last) - Math.floor(Math.max(first, 0)));
}
