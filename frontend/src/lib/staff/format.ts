/** Staff display helpers: Nigeria time, money figures, plain waiting ages. */
import { formatMoney } from "@/lib/format";

const day = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Africa/Lagos",
  weekday: "short",
  day: "numeric",
  month: "short",
});

/** "Sat 21 Nov" in Nigeria time; undefined for a missing or broken date. */
export function shortDay(iso: string | null | undefined): string | undefined {
  if (!iso) return undefined;
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? undefined : day.format(date);
}

/** The Monday that starts a Nigeria day's pay week; undefined for a broken date. */
export function payWeekStart(day: string): string | undefined {
  const date = lagosDayBounds(day) && new Date(`${day}T00:00:00Z`);
  if (!date) return undefined;
  date.setUTCDate(date.getUTCDate() - ((date.getUTCDay() + 6) % 7));
  return date.toISOString().slice(0, 10);
}

/** "Mon 23 Nov to Sun 29 Nov" for the pay week starting on that Monday. */
export function payWeek(monday: string): string {
  const start = Date.parse(`${monday}T12:00:00+01:00`);
  return [start, start + 6 * 86_400_000].map((at) => day.format(new Date(at))).join(" to ");
}

/** How long something has waited: "Under an hour", "5 hours", "1 day", "12 days". */
export function waitingFor(
  iso: string | null | undefined,
  now: Date = new Date(),
): string | undefined {
  if (!iso) return undefined;
  const at = Date.parse(iso);
  if (!Number.isFinite(at)) return undefined;
  const hours = Math.max(0, Math.floor((now.getTime() - at) / 3_600_000));
  if (hours < 1) return "Under an hour";
  if (hours < 24) return `${hours} ${hours === 1 ? "hour" : "hours"}`;
  const days = Math.floor(hours / 24);
  return `${days} ${days === 1 ? "day" : "days"}`;
}

/**
 * A money figure from the API's exact decimal string, in the app's one money style
 * (the advertiser portal's: always two decimals). undefined (shown as "Unavailable")
 * for null or anything that is not a number.
 */
export function moneyFigure(
  value: string | null | undefined,
  currency = "NGN",
): string | undefined {
  if (value === null || value === undefined || !/^-?\d+(\.\d+)?$/.test(value.trim()))
    return undefined;
  return formatMoney(value, currency);
}

/** A count from the API; undefined unless it is a whole number of zero or more. */
export function countFigure(value: number | null | undefined): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

/** The company behind a campaign, unless the campaign's name already starts with it. */
export function companyLine(campaign: string, company: string | null | undefined) {
  return company && !campaign.toLowerCase().startsWith(company.toLowerCase()) ? company : undefined;
}

/** "1 suspicious trip" / "3 suspicious trips". */
export function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

/**
 * The note under "Cars that drove today": "of 12 cars on running jobs". A running job is an
 * Active job on a campaign that is Active, not paused and not past its end date; the big
 * number counts cars that drove on such a job, so it is never more than this.
 */
export function runningCarsNote(cars: number): string {
  return `of ${plural(cars, "car", "cars")} on running jobs`;
}

/**
 * A Nigeria calendar day ("2026-12-02") as the inclusive UTC bounds of that day.
 * undefined for anything that is not a real date.
 */
export function lagosDayBounds(
  day: string | undefined,
): { start: string; end: string } | undefined {
  if (!day || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return undefined;
  const midnight = Date.parse(`${day}T00:00:00+01:00`);
  if (
    !Number.isFinite(midnight) ||
    new Date(midnight + 3_600_000).toISOString().slice(0, 10) !== day
  )
    return undefined;
  return {
    start: new Date(midnight).toISOString(),
    end: new Date(midnight + 86_400_000 - 1).toISOString(),
  };
}

/** A phone as Driver contact shows it: its first three and last four digits, the rest hidden. */
export function maskPhone(phone: string): string {
  const digits = phone.replace(/[\s()-]/g, "");
  return `${digits.slice(0, 3)}${"*".repeat(Math.max(digits.length - 7, 3))}${digits.slice(-4)}`;
}
