import type { DriverApiRead } from "@/lib/driver/driver-read";
import { formatMoney } from "@/lib/format";

type ActiveAssignment = { assignment?: { offer_terms?: { payout?: unknown } | null } | null };

/**
 * The driver Help page's pay line: the accepted job's day rate when it is a
 * `payout_v4` offer with a positive rate and target, otherwise a line that never
 * invents a value. No framework imports, so the website and the driver app share it.
 */
export function driverHelpPayText(active: DriverApiRead<ActiveAssignment>): string {
  const payout =
    active.state === "ready"
      ? (active.data.assignment?.offer_terms?.payout as Record<string, unknown> | undefined)
      : undefined;
  return payout?.formula_version === "payout_v4" &&
    Number(payout.daily_rate_naira) > 0 &&
    Number(payout.daily_target_miles) > 0
    ? `Your day rate is ${formatMoney(String(payout.daily_rate_naira))} for ${String(payout.daily_target_miles)} miles inside the campaign area; shorter days earn a proportional share, up to the day rate.`
    : "Your accepted job keeps its agreed pay terms; contact support for help with your calculation.";
}
