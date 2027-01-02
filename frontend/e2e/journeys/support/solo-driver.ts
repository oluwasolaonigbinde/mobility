import { expect, type Page } from "@playwright/test";
import { endTrip } from "../../support/end-trip";
import { AREA_MIDDLE, inDays } from "./advertiser";
import { picture, type Driver } from "./driver";
import { act } from "./people";
import { read, type Account } from "./system";

/** What happens to a driver who works for themselves, and what staff do about them. */

// --- applying ---------------------------------------------------------------------------

/** Opens the whole agreement from the application, as someone who reads it first. */
export async function readAgreement(page: Page) {
  const opened = page.waitForEvent("popup");
  await page.getByRole("link", { name: "Read the full agreement" }).click();
  const agreement = await opened;
  await expect(
    agreement.getByRole("heading", { level: 1, name: "Driver agreement" }),
  ).toBeVisible();
  await agreement.close();
}

/** Finance checks a driver's account and records a synthetic test-transfer reference. */
export async function checkDriverBank(page: Page, driver: Driver, account: Account) {
  await page.goto("/admin/finance/payouts?tab=bank-checks");
  const button = `Check bank details for ${driver.name}`;
  await act(page, button, "Mark as checked", async (dialog) => {
    await dialog.getByRole("button", { name: "Show bank details" }).click();
    await expect(dialog).toContainText(account.number);
    await expect(dialog).toContainText(account.name);
    await dialog.getByLabel("Test-transfer reference").fill(`TEST ${driver.name}`);
  });
  await expect(page.getByRole("button", { name: button })).toBeHidden();
}

/** Approves a car whose insurance runs out on the given Lagos date. */
export async function approveCarInsuredUntil(page: Page, driver: Driver, day: string) {
  await page.goto("/admin/compliance?kind=cars");
  await page.getByRole("link", { name: driver.plate, exact: true }).click();
  await page.waitForURL("**/compliance/cars/**");
  await page.getByRole("button", { name: "Show documents" }).click();
  await page.getByLabel("Registration expires").fill(inDays(365).slice(0, 10));
  await page.getByLabel("Insurance expires").fill(day);
  await act(page, "Approve", "Approve");
}

// --- jobs and photos ----------------------------------------------------------------------

/** One job's card on the driver's Jobs page. */
export const jobCard = (app: Page, campaign: string) =>
  app.locator("[id^=photos-]").filter({ has: app.getByRole("heading", { name: campaign }) });

/** Compliance sends the photos of a driver's fitted car back, saying what is wrong. */
export async function refusePhotos(page: Page, driver: Driver, why: string) {
  await page.goto("/admin/compliance?kind=installations");
  await page.getByRole("link", { name: driver.name, exact: true }).click();
  await page.waitForURL("**/compliance/installations/**");
  await act(page, "Ask for changes", "Send to driver", (dialog) =>
    dialog.getByLabel("What needs to change").fill(why),
  );
}

// --- trips --------------------------------------------------------------------------------

/** About 1.3 km at once: no car does that in ten seconds. */
const JUMP = 0.012;

/**
 * A trip like `driveTrip`'s, about 50 m north every 10 seconds, on which something happens:
 * the connection is gone from one step to another, or the phone's position jumps at a step.
 * A lane offset keeps the routes distinct.
 */
export async function driveTripWith(
  app: Page,
  steps: number,
  happens: { lane: number; offline?: [from: number, to: number]; jumpAt?: number },
) {
  const { lane, offline, jumpAt = Infinity } = happens;
  const health = app.getByTestId("tracking-health");
  const at = (step: number) =>
    app.context().setGeolocation({
      longitude: AREA_MIDDLE.longitude + lane * 0.002,
      latitude: AREA_MIDDLE.latitude + step * 0.00045 + (step >= jumpAt ? JUMP : 0),
      accuracy: 8,
    });
  await at(0);
  await app.goto("/driver/track");
  await app.getByRole("button", { name: "Start trip" }).click();
  await expect(app.getByRole("button", { name: "End trip" })).toBeEnabled();
  try {
    for (let step = 1; step <= steps; step += 1) {
      await app.waitForTimeout(10_000);
      if (step === offline?.[0]) await app.context().setOffline(true);
      if (step === offline?.[1]) {
        await expect.soft(health).toContainText("Saved on this phone", { timeout: 1_000 });
        await app.context().setOffline(false);
      }
      await at(step);
    }
  } finally {
    if (offline) await app.context().setOffline(false);
  }
  await app.waitForTimeout(1_000);
  if (offline) await expect(health).toContainText("Sent", { timeout: 60_000 });
  await endTrip(app);
  await expect(app.getByRole("button", { name: "Start trip" })).toBeVisible({ timeout: 60_000 });
}

export type Trip = {
  id: string;
  /** Whole seconds to pay for. */
  paid: number;
  /** Whole seconds in which the position jumped. */
  jumped: number;
  /** Seconds between each position and the next. */
  gaps: number[];
};

/**
 * The driver's trips, oldest first, with their pay worked out here from the positions the
 * server took. Every trip above goes straight north inside the area without a stop, so all
 * the time between two positions counts, but where the car would have done over 180 km/h.
 */
export function tripsOf(driver: Driver): Trip[] {
  return read<{ id: string; at: number[]; north: number[] }>(
    `SELECT t.id,
            array_agg(extract(epoch FROM p.recorded_at - t.started_at)::float8
                      ORDER BY p.recorded_at) AS at,
            array_agg(p.latitude::float8 ORDER BY p.recorded_at) AS north
       FROM trip_sessions t
       JOIN location_pings p ON p.trip_session_id = t.id
       JOIN driver_profiles d ON d.id = t.driver_profile_id
       JOIN users u ON u.id = d.user_id
      WHERE u.email = '${driver.email}' AND t.ended_at IS NOT NULL
      GROUP BY t.id ORDER BY t.started_at`,
  ).map(({ id, at, north }) => {
    const trip: Trip = { id, paid: 0, jumped: 0, gaps: [] };
    // The browser may report the position a trip starts at twice, as one and the same fix.
    for (let next = at[1] === at[0] ? 2 : 1; next < at.length; next += 1) {
      const [from, to] = [at[next - 1]!, at[next]!];
      const whole = Math.floor(Math.max(to, 0)) - Math.floor(Math.max(from, 0));
      const kilometres = Math.abs(north[next]! - north[next - 1]!) * 111.2;
      if (kilometres > 0.001 && kilometres / ((to - from) / 3600) > 180) trip.jumped += whole;
      else trip.paid += whole;
      trip.gaps.push(to - from);
    }
    return trip;
  });
}

/** The check that is on a trip, once the system has made one. */
export async function checkOn(trip: Trip): Promise<string> {
  let flags: { id: string; flag_type: string }[] = [];
  await expect
    .poll(
      () => {
        flags = read(`SELECT id, flag_type FROM fraud_flags WHERE trip_session_id = '${trip.id}'`);
        return flags.map(({ flag_type }) => flag_type);
      },
      { message: "the product's own checks flag the trip", timeout: 180_000 },
    )
    .toEqual(["impossible_speed"]);
  return flags[0]!.id;
}

// --- messages -----------------------------------------------------------------------------

/** What the bell on the driver's pages lists. */
export async function bell(app: Page) {
  await app.goto("/driver");
  await app.getByRole("button", { name: /^Notifications/ }).click();
  return app.getByRole("region", { name: "Notifications" });
}
