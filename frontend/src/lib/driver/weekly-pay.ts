import { formatMoney } from "@/lib/format";
import { frozenJob } from "./frozen-job";

/** The pay rule as every driver reads it, on the website and in the app. */
export const PAY_SHARE_RULE = "Fewer hours pay a share. More hours pay nothing extra.";

/** When the money comes, in the same words wherever a driver looks for it. */
export const PAY_DAY = "Paid every week, usually on Monday, for the week that ended on Sunday.";

/** Beside a trip's counted time, which may be worth less than its hours. */
export const FULL_WEEK_NOTE = "Only the first 40 hours in a week, Monday to Sunday, are paid.";

/** A job's own frozen weekly pay, "₦72,000.00 a week"; null when its terms carry no amount. */
export function weeklyPayAmount(offerTerms: unknown): string | null {
  const { weeklyAmount, currency } = frozenJob(offerTerms);
  return weeklyAmount && currency ? `${formatMoney(weeklyAmount, currency)} a week` : null;
}

/** What earns that amount, under it on a job. */
export const WEEKLY_PAY_RULE = `For 40 hours in the campaign area. ${PAY_SHARE_RULE}`;

/** The amount, the rule and the pay day as one answer (Help). */
export function weeklyPayText(offerTerms: unknown): string | null {
  const amount = weeklyPayAmount(offerTerms);
  return amount
    ? `${amount} for 40 hours in the campaign area. ${PAY_SHARE_RULE} ${PAY_DAY}`
    : null;
}
