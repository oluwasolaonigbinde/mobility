import type { DriverApiRead } from "@/lib/driver/driver-read";
import { PAY_DAY, PAY_SHARE_RULE, weeklyPayText } from "@/lib/driver/weekly-pay";

type ActiveAssignment = { assignment?: { offer_terms?: unknown } | null };

/**
 * The driver Help page's pay line: the running job's weekly pay, otherwise the rule
 * without an amount. No framework imports, so the website and the driver app share it.
 */
export function driverHelpPayText(active: DriverApiRead<ActiveAssignment>): string {
  const pay = active.state === "ready" ? weeklyPayText(active.data.assignment?.offer_terms) : null;
  return pay
    ? `Your job pays ${pay}`
    : `Each job pays a weekly amount for 40 hours in the campaign area. ${PAY_SHARE_RULE} ${PAY_DAY} Open Jobs to see your job's amount.`;
}
