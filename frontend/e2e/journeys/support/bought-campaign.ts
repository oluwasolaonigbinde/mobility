import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { expect, type Browser, type Locator, type Page } from "@playwright/test";
import { endTrip } from "../../support/end-trip";
import { AREA_MIDDLE } from "./advertiser";
import { picture, sendCar, sendDetails, setUpLogin, startApplication, type Driver } from "./driver";
import {
  act,
  fillBankAccount,
  newBrowser,
  now,
  pageSays,
  registerCompany,
  type Company,
} from "./people";
import { checkFleetBank, review } from "./staff";
import { moveClock, openBankAccount, openEmail, read, type Account } from "./system";

/** What journey B does beyond the shared steps: refused artwork, a declined card, the live
 *  map's delay, a new design, more time, and reading what an advertiser downloads. */

/** A checked fleet and its approved drivers, each with a login. */
export async function fleetWithDrivers(
  browser: Browser,
  staff: Page,
  owner: Company,
  account: Account,
  drivers: Driver[],
) {
  const page = await newBrowser(browser);
  await registerCompany(page, "fleet", owner);
  await openBankAccount(account);
  await page.getByRole("link", { name: "Send bank details" }).click();
  await fillBankAccount(page, account, "This is our account");
  await page.getByLabel("I agree").check();
  await page.getByRole("button", { name: "Send bank details" }).click();
  await expect(page.getByText("We're checking your bank account.")).toBeVisible();
  await checkFleetBank(staff, owner.company, true);
  await openEmail(owner.email, "Your fleet is ready");
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.goto("/fleet");
  await page.getByRole("button", { name: "Copy joining link" }).click();
  await expect(page.getByText("Link copied.")).toBeVisible();
  const link = await page.evaluate(() => navigator.clipboard.readText());
  await page.context().close();

  const each = (step: (own: Page, driver: Driver) => Promise<void>) =>
    Promise.all(
      drivers.map(async (driver) => {
        const own = await newBrowser(browser);
        await step(own, driver);
        await own.context().close();
      }),
    );
  await each(async (own, driver) => {
    await own.goto(await startApplication(own, driver, link));
    await sendDetails(own, driver);
    await sendCar(own, driver);
  });
  for (const driver of drivers) {
    await review(staff, "drivers", driver.name);
    await review(staff, "cars", driver.plate);
  }
  await each(setUpLogin);
}

/** Opens the one artwork waiting for review, from the campaign's Artwork tab. */
export async function openArtworkReview(staff: Page, campaign: string) {
  await staff.goto(`/admin/campaigns/${campaign}?tab=artwork`);
  await staff.getByRole("list", { name: "Artwork" }).getByRole("link", { name: "Review" }).click();
  await staff.waitForURL("**/compliance/artwork/**");
}

/** Chooses a file for a picker on the campaign's page and sends it once it is checked. */
export async function sendArtwork(
  page: Page,
  label: RegExp,
  send: string,
  file: Awaited<ReturnType<typeof picture>>,
) {
  await page.waitForLoadState("networkidle"); // a file chosen before the page is ready is lost
  await page.getByLabel(label).setInputFiles(file);
  await expect(page.getByText("Uploaded", { exact: true })).toBeVisible({ timeout: 90_000 });
  await page.getByRole("button", { name: send }).click();
}

/** From an invoice's "Pay online" to Paystack's page for exactly this amount. */
export async function openCheckout(page: Page, total: string) {
  await page.getByRole("button", { name: "Pay online" }).click();
  await page.waitForURL("https://checkout.paystack.com/**");
  await expect(page.getByRole("heading", { name: `Pay NGN ${total}` })).toBeVisible();
}

/** Pays, and is told so on the site's own Billing page. `beforeReturning` runs while they are
 *  still at Paystack, when only its webhook has told Cardvert. */
export async function payWithGoodCard(
  page: Page,
  total: string,
  beforeReturning?: () => Promise<void>,
) {
  await openCheckout(page, total);
  await page.getByRole("button", { name: `Pay NGN ${total}` }).click();
  const back = page.getByRole("link", { name: "Return to the shop" });
  await expect(back).toBeVisible();
  await beforeReturning?.();
  await back.click();
  await page.waitForURL("/advertiser/billing?payment=confirmed");
  await expect(page.getByRole("status").filter({ hasText: "Payment confirmed" })).toBeVisible();
}

/** Billing, once the payment is on the invoice: that takes a moment longer. */
export const owesNothing = (page: Page) =>
  pageSays(page, "/advertiser/billing", (billing) =>
    now(billing.getByText("Nothing to pay right now.")).toBeVisible(),
  );

const put = (app: Page, north: number, lane: number) =>
  app.context().setGeolocation({
    latitude: AREA_MIDDLE.latitude + north,
    longitude: AREA_MIDDLE.longitude + lane * 0.002,
    accuracy: 8,
  });

/** Where the first stretch below is driven, so where the delayed map shows the cars. */
export const FIRST_STRETCH = {
  from: AREA_MIDDLE.latitude - 0.03,
  to: AREA_MIDDLE.latitude - 0.027,
};

const FIVE_MINUTES = 5 * 60_000;

/**
 * Every car starts a trip and drives north through the area for over 20 minutes; `look` is
 * called while they are still driving. Twice the signal is lost for 8 to 14 minutes, which the
 * clock skips, and the car is back about 3 km further on: as fast as town traffic, and a
 * gap short enough that nothing about the trip is suspicious.
 *
 * The map shows where cars were 15 minutes before the last full five minutes. The second
 * stretch starts just after that moment, so a map even a minute too early would show it.
 */
export async function driveForHalfAnHour(apps: Page[], look: () => Promise<void>) {
  const drive = (north: number, steps: number) =>
    Promise.all(
      apps.map(async (app, lane) => {
        for (let step = 0; step <= steps; step += 1) {
          await put(app, north + step * 0.00045, lane);
          await app.waitForTimeout(10_000);
        }
      }),
    );
  await Promise.all(
    apps.map(async (app, lane) => {
      await put(app, -0.03, lane);
      await app.goto("/driver/track");
      await app.getByRole("button", { name: "Start trip" }).click();
      await expect(app.getByRole("button", { name: "End trip" })).toBeEnabled();
    }),
  );
  await drive(-0.03, 5);
  const second = Math.ceil((Date.now() + 8 * 60_000) / FIVE_MINUTES) * FIVE_MINUTES;
  const looking = second + 3 * FIVE_MINUTES;
  for (const [north, from] of [
    [0, second],
    [0.03, looking - 40_000],
  ] as const) {
    await Promise.all(apps.map((app) => app.context().setGeolocation(null)));
    moveClock(new Date(from).toISOString());
    await drive(north, 3);
  }
  await new Promise((over) => setTimeout(over, looking + 1_000 - Date.now()));
  const [justTooNew] = read<{ cars: number }>(
    `SELECT count(DISTINCT trip_session_id)::int AS cars FROM location_pings
      WHERE recorded_at > '${new Date(second).toISOString()}'
        AND recorded_at <= '${new Date(second + 60_000).toISOString()}'`,
  );
  expect(justTooNew!.cars, "cars with a position the map must still hide").toBe(apps.length);
  try {
    await look();
  } finally {
    await Promise.all(
      apps.map(async (app) => {
        await endTrip(app);
        await expect(app.getByRole("button", { name: "Start trip" })).toBeVisible({
          timeout: 60_000,
        });
      }),
    );
  }
}

type Trip = { seconds: number; metres: number };

/**
 * What each of a driver's trips comes to, worked out here from the positions the server took:
 * the seconds that are paid (none for a stretch without signal for over two minutes) and the
 * metres from each position to the next. Oldest trip first.
 */
export function tripsOf(driver: Driver): Trip[] {
  return read<Trip>(
    `SELECT sum(CASE WHEN gap <= 120 THEN floor(here) - floor(last) ELSE 0 END)::int AS seconds,
            sum(metres)::float8 AS metres
       FROM (SELECT t.id, t.started_at,
                    greatest(extract(epoch FROM p.recorded_at - t.started_at), 0) AS here,
                    greatest(extract(epoch FROM lag(p.recorded_at) OVER w - t.started_at), 0) AS last,
                    extract(epoch FROM p.recorded_at - lag(p.recorded_at) OVER w) AS gap,
                    ST_Distance(p.geom::geography, (lag(p.geom) OVER w)::geography) AS metres
               FROM trip_sessions t
               JOIN location_pings p ON p.trip_session_id = t.id
               JOIN driver_profiles d ON d.id = t.driver_profile_id
               JOIN users u ON u.id = d.user_id
              WHERE u.email = '${driver.email}'
             WINDOW w AS (PARTITION BY t.id ORDER BY p.recorded_at)) steps
      GROUP BY id, started_at ORDER BY started_at`,
  );
}

/** The subject of every email an address got, read or not. */
export async function emailsTo(to: string): Promise<string[]> {
  const query = encodeURIComponent(`to:"${to}"`);
  const answer = await fetch(`http://127.0.0.1:38025/api/v1/search?query=${query}&limit=200`);
  const { messages } = (await answer.json()) as { messages: { Subject: string }[] };
  return messages.map(({ Subject }) => Subject);
}

/** The figures of a results card or an invoice, by their labels: { "Trips passed": "3" }. */
export async function figures(within: Locator): Promise<Record<string, string>> {
  await expect(within.locator("dt").first()).toBeVisible();
  return Object.fromEntries(
    await within.locator("dt").evaluateAll((labels) =>
      labels.map((label) => {
        const value = label.nextElementSibling;
        return [label.textContent!.trim(), (value?.textContent ?? "").trim()];
      }),
    ),
  );
}

/** Presses a download link and gives back the file, as the advertiser's computer has it. */
export async function download(page: Page, link: Locator): Promise<Buffer> {
  const [file] = await Promise.all([page.waitForEvent("download"), link.click()]);
  return readFileSync(await file.path());
}

/** A report's spreadsheet by "Section / Measure" (and the day or area): its values. */
export function reportRows(csv: Buffer): Map<string, string> {
  const [head, ...lines] = csv.toString("utf8").replace("\uFEFF", "").trim().split("\n");
  const cells = (line: string) =>
    [...line.matchAll(/(?:^|,)(?:"((?:[^"]|"")*)"|([^,]*))/g)].map(
      ([, quoted, bare]) => quoted?.replaceAll('""', '"') ?? bare ?? "",
    );
  const names = cells(head!);
  const rows = lines.map((line) => {
    const row = cells(line);
    return Object.fromEntries(names.map((name, index) => [name, row[index] ?? ""]));
  });
  return new Map(
    rows.map((row) => [
      [row.Section, row.Measure, row.Date || row.Area || row.Artwork].filter(Boolean).join(" / "),
      row.Value!,
    ]),
  );
}

/** The words of a PDF our reports are made as. Its letters are kept as letters in it. */
export function pdfText(pdf: Buffer): string {
  const script = `
import base64, re, sys, zlib
for part in re.findall(rb"stream\\r?\\n(.*?)endstream", sys.stdin.buffer.read(), re.S):
    try:
        page = zlib.decompress(base64.a85decode(part.strip(), adobe=True)).decode("latin1")
    except (ValueError, zlib.error):
        continue
    print("\\n".join(re.findall(r"\\((.*?)\\) Tj", page)))
`;
  return execFileSync("python3", ["-c", script], { input: pdf, encoding: "utf8" });
}

/** Says yes to the advertiser's request on the campaign's Changes tab. */
export async function approveChange(staff: Page, campaign: string, reason: string) {
  await staff.goto(`/admin/campaigns/${campaign}?tab=changes`);
  await act(staff, "Approve change", "Approve change", (dialog) =>
    dialog.getByLabel("Reason").fill(reason),
  );
}
