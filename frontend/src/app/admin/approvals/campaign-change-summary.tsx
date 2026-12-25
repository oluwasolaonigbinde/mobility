import { Facts } from "@/components/staff/review-layout";
import type { components } from "@/lib/api/schema";
import { formatDate, formatMoney } from "@/lib/format";

type Change = Pick<
  components["schemas"]["CampaignChangeRead"],
  "status" | "impact_preview" | "requested_liability_amount"
>;

function facts(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/** The reason it was asked for, then only what would change. */
export function CampaignChangeSummary({ change, currency }: { change: Change; currency: string }) {
  const before = facts(change.impact_preview.before);
  const after = facts(change.impact_preview.after);
  const reason = change.impact_preview.request_reason;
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
  const waits =
    change.status === "pending_funding" || change.impact_preview.outcome === "await_funding";
  return (
    <>
      {typeof reason === "string" && reason.trim() ? <p className="staff-note">{reason}</p> : null}
      <Facts
        items={[
          ...differs,
          ...(waits || Number(change.requested_liability_amount) !== 0
            ? [
                {
                  label: "Funding needed",
                  value: `${formatMoney(change.requested_liability_amount, currency)}${waits ? " · Waiting for funding" : ""}`,
                },
              ]
            : []),
        ]}
      />
    </>
  );
}
