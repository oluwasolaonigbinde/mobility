import type { components } from "@/lib/api/schema";
import { FULL_WEEK_NOTE } from "@/lib/driver/weekly-pay";
import { formatDate, formatDuration, formatMoneyExact } from "@/lib/format";

export type Fleet = components["schemas"]["FleetRead"];
type FleetPay = components["schemas"]["FleetPayRead"];
type DriverWeek = components["schemas"]["FleetDriverWeekRead"];
type FleetDriver = components["schemas"]["FleetDriverRead"];

/** A driver's standing as their fleet owner reads it: one word, never a reason (D235). */
export const FLEET_DRIVER_STANDING: Record<
  FleetDriver["status"],
  { label: string; tone: "green" | "amber" | "coral" }
> = {
  pending: { label: "Waiting", tone: "amber" },
  active: { label: "Active", tone: "green" },
  suspended: { label: "Suspended", tone: "coral" },
  rejected: { label: "Not accepted", tone: "coral" },
};

/** Where the owner's bank account stands and what happens next, on their home page. */
export function bankAccountText({ status, bank_account: bank }: Fleet): string {
  const first = status === "pending";
  switch (bank) {
    case "not_sent":
      return "Send your company's bank details. We check them, and then you can invite your drivers.";
    case "waiting":
      return first
        ? "We're checking your bank account. Your joining link appears here once it's checked."
        : "We're checking your new bank account. Your transfers wait until it's checked.";
    case "refused":
      return first
        ? "We couldn't confirm your bank account. Send the details again to go on."
        : "We couldn't confirm your new bank account. Send the details again. Your transfers wait until it's checked.";
    case "checked":
      return "Your bank account is checked. Your drivers' pay goes there.";
  }
}

/** The same on the bank account page, where the form itself asks for the details. */
export function bankPageText(fleet: Fleet): string {
  if (fleet.payment_returned) return PAYMENT_RETURNED_TEXT;
  if (fleet.bank_account === "not_sent")
    return "Once we've checked your bank account, you can invite your drivers.";
  if (fleet.bank_account === "waiting" && fleet.status === "pending")
    return "We're checking your bank account. Then you can invite your drivers.";
  return bankAccountText(fleet);
}

export const FLEET_SUSPENDED_TEXT =
  "Your fleet is suspended. Your drivers can't take jobs or start trips. A trip already running can finish, and pay already earned is still sent.";

/** The hours a driver's week pays for at most. */
const PAID_WEEK_SECONDS = 40 * 3600;

export const PAYMENT_RETURNED_TEXT = "The bank returned a payment. Check your bank details.";

/** Where a driver's week of pay is, each part with its amount. */
function weekParts({
  transfers,
  returned,
  not_sent,
  went_to_overpaid,
  currency,
}: DriverWeek): { amount: string; status: string }[] {
  const money = (value: string) => formatMoneyExact(value, currency);
  return [
    ...transfers.map(({ status, amount, transfer_amount, paid_at }) => {
      const words = status === "paid" ? `Paid ${formatDate(paid_at)}` : "Being sent";
      // One transfer can pay several weeks: the bank statement shows the whole of it.
      const whole =
        Number(transfer_amount) === Number(amount)
          ? ""
          : `, part of a ${money(transfer_amount)} transfer`;
      return { amount: money(amount), status: `${words}${whole}` };
    }),
    ...[
      [returned, "Returned by the bank, not paid yet"],
      [not_sent, "Not sent yet"],
      [went_to_overpaid, "Not sent: it settled an earlier overpayment"],
    ]
      .filter(([amount]) => Number(amount) > 0)
      .map(([amount, status]) => ({ amount: money(amount!), status: status! })),
  ];
}

/** The fleet's money: each week, newest first, with every driver's hours and pay. */
export function presentFleetPay({ weeks, overpaid }: FleetPay) {
  const byWeek = Map.groupBy(weeks, (week) => week.week_start);
  return {
    weeks: [...byWeek].map(([start, drivers]) => ({
      key: start,
      title: `Week of ${formatDate(start)}`,
      // Said only where a driver's hours are more than the week pays for.
      note: drivers.some((week) => week.seconds > PAID_WEEK_SECONDS) ? FULL_WEEK_NOTE : null,
      drivers: drivers.map((week) => ({
        key: `${week.driver_profile_id}:${week.currency}`,
        name: week.full_name,
        hours: formatDuration(week.seconds),
        parts: weekParts(week),
      })),
    })),
    overpaid: overpaid.map((row) => ({
      key: `${row.driver_profile_id}:${row.currency}`,
      text: `We paid you ${formatMoneyExact(row.amount, row.currency)} too much for ${row.full_name}'s jobs. It comes off your next pay for ${row.full_name}.`,
    })),
  };
}
