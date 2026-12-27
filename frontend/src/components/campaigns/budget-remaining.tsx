import { remainingBudget, wholeMoney, type BudgetCampaign } from "@/lib/advertiser/budget-display";

/** What is left of the budget; just the budget while nothing has been used. */
export function BudgetRemaining({ campaign }: { campaign: BudgetCampaign }) {
  const { budget, remaining, currency } = remainingBudget(campaign);
  const amount = "font-display text-base sm:text-xl font-semibold whitespace-nowrap";
  if (!["active", "paused", "finished", "cancelled"].includes(campaign.status))
    return <p className={amount}>{wholeMoney(budget, currency)}</p>;
  return (
    <div>
      <p className={amount}>
        {wholeMoney(remaining, currency)}
        {remaining === null ? null : " left"}
      </p>
      <p className="text-muted text-sm whitespace-nowrap">
        {remaining === null ? "Budget" : "of"} {wholeMoney(budget, currency)}
      </p>
    </div>
  );
}
