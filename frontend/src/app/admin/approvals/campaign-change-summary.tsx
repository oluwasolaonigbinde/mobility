import { Facts } from "@/components/staff/review-layout";
import type { components } from "@/lib/api/schema";
import { carDays, daysLeft, guaranteeWords, withToday } from "@/lib/campaigns/guarantee";
import { formatDate, formatMoney } from "@/lib/format";
import { driverPayNeeded, shorterDates } from "@/lib/staff/campaign-changes";
import { plural } from "@/lib/staff/format";

type Change = Pick<
  components["schemas"]["CampaignChangeRead"],
  "impact_preview" | "driver_pay" | "guarantee_after"
>;

function facts(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/** The reason it was asked for, then only what would change. */
export function CampaignChangeSummary({
  change,
  currency,
  count,
}: {
  change: Change;
  currency: string;
  /** The guarantee as it stands, for a campaign that has one. */
  count?: components["schemas"]["StaffCampaignGuaranteeRead"];
}) {
  const before = facts(change.impact_preview.before);
  const after = facts(change.impact_preview.after);
  const reason = change.impact_preview.request_reason;
  const lowered = change.guarantee_after;
  const promise = lowered ?? count;
  const shorter = count && shorterDates(change);
  const missing =
    promise && shorter ? Math.max(0, promise.cars * promise.days - count.delivered_car_days) : 0;
  const differs = (
    [
      ["start_at", "Start date"],
      ["end_at", "End date"],
      ["budget_amount", "Budget"],
      ["daily_budget_amount", "Daily budget"],
    ] as const
  ).flatMap(([key, label]) => {
    const display = (value: unknown) =>
      value == null
        ? "Not set"
        : key.endsWith("_at")
          ? formatDate(String(value))
          : formatMoney(String(value), currency);
    const [from, to] = [display(before[key]), display(after[key])];
    return from === to ? [] : [{ label, value: `${from} → ${to}` }];
  });
  return (
    <>
      {typeof reason === "string" && reason.trim() ? <p className="staff-note">{reason}</p> : null}
      <Facts
        items={[
          ...differs,
          ...(change.driver_pay
            ? [{ label: "Funding needed", value: driverPayNeeded(change.driver_pay, currency) }]
            : []),
          ...(promise && (lowered || missing)
            ? [
                {
                  label: lowered ? "Guarantee becomes" : "Guarantee stays",
                  value: `${guaranteeWords(promise)} (${carDays(promise.cars * promise.days)})`,
                },
              ]
            : []),
          ...(shorter && missing
            ? [
                {
                  label: "Still missing",
                  value: `${carDays(missing)}. ${plural(daysLeft(shorter), "day", "days")} would be left${withToday(shorter.start_at)}.`,
                },
              ]
            : []),
        ]}
      />
    </>
  );
}
