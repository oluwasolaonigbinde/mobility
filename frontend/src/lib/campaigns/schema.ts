import { z } from "zod";
import { moneyMinor } from "@/lib/advertiser/budget-display";
import { MIN_GUARANTEED_CARS } from "@/lib/campaigns/guarantee";

/**
 * Campaign form validation — shared by the client wizard (instant feedback)
 * and the server action (authoritative re-validation). Mirrors backend
 * rules: name required, start < end, non-negative money.
 */

const moneyString = z
  .string()
  .trim()
  .regex(/^\d+(\.\d{1,2})?$/, "Enter a valid amount (e.g. 250000 or 250000.50)")
  .refine((v) => Number(v) >= 0, "Amount cannot be negative");

/** Optional money input: empty string means "not set". */
const optionalMoney = z
  .string()
  .trim()
  .transform((v) => (v === "" ? undefined : v))
  .pipe(moneyString.optional());

/** The server takes no more cars than this. */
const MAX_CARS = 2_147_483_647;

const optionalCars = z
  .string()
  .trim()
  .refine(
    (v) => v === "" || (/^\d+$/.test(v) && Number(v) >= 1 && Number(v) <= MAX_CARS),
    "Enter a whole number of cars",
  )
  .transform((v) => (v === "" ? undefined : Number(v)));

/** The browser's datetime-local shape: a Lagos wall-clock time without a zone. */
const DATETIME_LOCAL = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/;

const optionalDatetime = z
  .string()
  .trim()
  .transform((v) => (v === "" ? undefined : v))
  .pipe(
    z
      .string()
      .regex(DATETIME_LOCAL, "Enter a valid date and time")
      .refine((v) => !Number.isNaN(Date.parse(v)), "Enter a valid date and time")
      .optional(),
  );

export const GUARANTEE_NEEDS_CARS = `A guarantee needs at least ${MIN_GUARANTEED_CARS} cars.`;

export const campaignBasicsSchema = z
  .object({
    name: z.string().trim().min(1, "Campaign name is required").max(255, "Name is too long"),
    description: z
      .string()
      .trim()
      .max(2000, "Description is too long")
      .transform((v) => (v === "" ? undefined : v))
      .optional(),
    start_at: optionalDatetime,
    end_at: optionalDatetime,
    budget_amount: optionalMoney,
    daily_budget_amount: optionalMoney,
    cars_wanted: optionalCars,
    guarantee_wanted: z.boolean(),
  })
  .superRefine((data, ctx) => {
    if (data.start_at && data.end_at && Date.parse(data.start_at) >= Date.parse(data.end_at)) {
      ctx.addIssue({
        code: "custom",
        path: ["end_at"],
        message: "End must be after start",
      });
    }
    const total = moneyMinor(data.budget_amount);
    const daily = moneyMinor(data.daily_budget_amount);
    if (total !== null && daily !== null && daily > total) {
      ctx.addIssue({
        code: "custom",
        path: ["daily_budget_amount"],
        message: "The daily budget cannot exceed the total budget.",
      });
    }
    if (data.guarantee_wanted && data.cars_wanted && data.cars_wanted < MIN_GUARANTEED_CARS) {
      ctx.addIssue({
        code: "custom",
        path: ["cars_wanted"],
        message: GUARANTEE_NEEDS_CARS,
      });
    }
  });

export const creativeSchema = z.object({
  name: z.string().trim().min(1, "Artwork name is required").max(255),
  creative_type: z.enum(["image", "pdf"]),
  placement: z.enum(["vehicle_exterior", "vehicle_interior"]),
  stored_file_id: z.string().uuid("Add your artwork file first"),
  original_filename: z.string().trim().min(1, "Add your artwork file first"),
});

export const campaignWizardSchema = z.object({
  basics: campaignBasicsSchema,
  creatives: z.array(creativeSchema).max(10, "You can add up to 10 designs."),
});

export type CampaignWizardInput = z.input<typeof campaignWizardSchema>;
export type CampaignWizard = z.output<typeof campaignWizardSchema>;

/** Nigeria observes no daylight saving, so Lagos time is always UTC+01:00. */
const LAGOS_OFFSET_MS = 60 * 60 * 1000;

/**
 * Convert a validated datetime-local value, entered as Lagos wall-clock time, to
 * the instant the API expects. Server actions run in the server's own zone, so the
 * offset is explicit rather than inferred from the runtime.
 */
export function toApiDatetime(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const withSeconds = value.length === 16 ? `${value}:00` : value;
  return new Date(`${withSeconds}+01:00`).toISOString();
}

/**
 * Validate a datetime-local value as a real Lagos wall-clock time (rejecting, for
 * example, 30 February, which `Date` would silently roll forward) and return the
 * API instant, or null when it is blank, malformed or impossible.
 */
export function lagosLocalToApi(value: string): string | null {
  if (!DATETIME_LOCAL.test(value)) return null;
  const withSeconds = value.length === 16 ? `${value}:00` : value;
  const time = Date.parse(`${withSeconds}+01:00`);
  if (Number.isNaN(time)) return null;
  if (new Date(time + LAGOS_OFFSET_MS).toISOString().slice(0, 19) !== withSeconds) return null;
  return new Date(time).toISOString();
}

/** The same Lagos wall-clock time one calendar year ahead; 29 February becomes 28 February. */
export function lagosDatetimeLocalOneYearAhead(now: number = Date.now()): string {
  const local = new Date(now + LAGOS_OFFSET_MS);
  const year = local.getUTCFullYear() + 1;
  const month = local.getUTCMonth();
  const day = Math.min(local.getUTCDate(), new Date(Date.UTC(year, month + 1, 0)).getUTCDate());
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${year}-${pad(month + 1)}-${pad(day)}T${pad(local.getUTCHours())}:${pad(local.getUTCMinutes())}`;
}

/** Render an API instant as a Lagos datetime-local value for a form default. */
export function toLagosDatetimeLocal(iso: string | null | undefined): string {
  if (!iso) return "";
  const time = Date.parse(iso);
  return Number.isNaN(time) ? "" : new Date(time + LAGOS_OFFSET_MS).toISOString().slice(0, 16);
}
