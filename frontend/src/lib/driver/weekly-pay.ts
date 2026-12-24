import { formatMoney } from "@/lib/format";
import { frozenJob } from "./frozen-job";

/** The pay rule as every driver reads it, on the website and in the app. */
export const PAY_SHARE_RULE = "Fewer hours pay a share. More hours pay nothing extra.";

/** A job's own frozen weekly pay in words; null when its terms carry no amount. */
export function weeklyPayText(offerTerms: unknown): string | null {
  const { weeklyAmount, currency } = frozenJob(offerTerms);
  return weeklyAmount && currency
    ? `${formatMoney(weeklyAmount, currency)} a week for 40 hours in the campaign area. ${PAY_SHARE_RULE}`
    : null;
}
