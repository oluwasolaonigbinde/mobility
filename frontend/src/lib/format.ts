/**
 * Display formatting for backend values.
 * The API serializes decimals as strings (exact precision) — parse at the
 * display boundary only, never for arithmetic.
 */

const numberFmt = new Intl.NumberFormat("en-NG");

export function formatCount(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return "—";
  const n = typeof value === "string" ? Number(value) : value;
  if (!Number.isFinite(n)) return "—";
  return numberFmt.format(Math.round(n));
}

export function formatMoney(
  value: string | number | null | undefined,
  currency: string = "NGN",
): string {
  if (value === null || value === undefined) return "—";
  const n = typeof value === "string" ? Number(value) : value;
  if (!Number.isFinite(n)) return "—";
  return new Intl.NumberFormat("en-NG", {
    style: "currency",
    currency,
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(n);
}

/** 0–1 score → percentage string */
export function formatScore(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return "—";
  const n = typeof value === "string" ? Number(value) : value;
  if (!Number.isFinite(n)) return "—";
  return `${Math.round(n * 100)}%`;
}

const dateFmt = new Intl.DateTimeFormat("en-NG", {
  timeZone: "Africa/Lagos",
  day: "numeric",
  month: "short",
  year: "numeric",
});

export function formatDate(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "—" : dateFmt.format(d);
}

const longDayFmt = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Africa/Lagos",
  day: "numeric",
  month: "long",
});

const dateTimeFmt = new Intl.DateTimeFormat("en-NG", {
  timeZone: "Africa/Lagos",
  hourCycle: "h23",
  day: "numeric",
  month: "short",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
});

/** Date + wall-clock time — for instants where the hour matters (rate flips). */
export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return "—";
  if (/^\d{4}-\d{2}-\d{2}$/.test(iso)) return formatDate(iso);
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "—" : dateTimeFmt.format(d);
}

/** "Mon 28 Dec" in Nigeria time. */
export const weekdayFmt = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Africa/Lagos",
  weekday: "short",
  day: "numeric",
  month: "short",
});

const yearFmt = new Intl.DateTimeFormat("en-GB", { timeZone: "Africa/Lagos", year: "numeric" });

/** "Sun 3 Jan", with its year when that isn't this one ("Sun 3 Jan 2027"). */
export function formatDay(iso: string, now: Date = new Date()): string {
  const at = new Date(iso);
  const year = yearFmt.format(at);
  return `${weekdayFmt.format(at)}${year === yearFmt.format(now) ? "" : ` ${year}`}`;
}

const clockFmt = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Africa/Lagos",
  hourCycle: "h23",
  hour: "2-digit",
  minute: "2-digit",
});

/** "Mon 28 Dec, 14:05" in Nigeria time, for a time a few days away. */
export function formatDayTime(iso: string): string {
  const at = new Date(iso);
  return `${weekdayFmt.format(at)}, ${clockFmt.format(at)}`;
}

/** "Sun 27 Dec, 09:33" for something that happened, with its year when that isn't this one. */
export function formatWhen(iso: string, now?: Date): string {
  return `${formatDay(iso, now)}, ${clockFmt.format(new Date(iso))}`;
}

/** ", 00:00" in Nigeria time, or nothing for the last minute of a day. */
export function endClock(iso: string): string {
  const time = clockFmt.format(new Date(iso));
  return time === "23:59" ? "" : `, ${time}`;
}

/**
 * When a job ends: "10 January" at the end of that day, else "11 January, 00:00", so
 * midnight is never read as the whole day. The API's notices say it the same way.
 */
export function formatEnd(iso: string): string {
  return `${longDayFmt.format(new Date(iso))}${endClock(iso)}`;
}

export function formatDateRange(
  start: string | null | undefined,
  end: string | null | undefined,
): string {
  if (!start && !end) return "No dates yet";
  return `${formatDate(start)} to ${formatDate(end)}`;
}

export function formatKm(meters: string | number | null | undefined): string {
  if (meters === null || meters === undefined) return "—";
  const n = typeof meters === "string" ? Number(meters) : meters;
  if (!Number.isFinite(n)) return "—";
  return `${numberFmt.format(Math.round(n / 1000))} km`;
}

/** Whole seconds → "2 h 41 min", never rounded up (under a minute shows seconds). */
export function formatDuration(seconds: string | number | null | undefined): string {
  if (seconds === null || seconds === undefined) return "—";
  const n = typeof seconds === "string" ? Number(seconds) : seconds;
  if (!Number.isFinite(n) || n < 0) return "—";
  const whole = Math.floor(n);
  const hours = Math.floor(whole / 3600);
  const minutes = Math.floor((whole % 3600) / 60);
  if (whole > 0 && whole < 60) return `${whole} sec`;
  if (hours === 0) return `${minutes} min`;
  return minutes === 0 ? `${hours} h` : `${hours} h ${minutes} min`;
}

/** Money with kobo always shown — for surfaces that prove an equation. */
export function formatMoneyExact(
  value: string | number | null | undefined,
  currency: string = "NGN",
): string {
  if (value === null || value === undefined) return "—";
  const n = typeof value === "string" ? Number(value) : value;
  if (!Number.isFinite(n)) return "—";
  return new Intl.NumberFormat("en-NG", {
    style: "currency",
    currency,
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(n);
}
