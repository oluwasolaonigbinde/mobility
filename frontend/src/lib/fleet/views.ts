import type { components } from "@/lib/api/schema";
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

/** Where the owner's bank account stands and what happens next. */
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

export const FLEET_SUSPENDED_TEXT =
  "Your fleet is suspended. Your drivers can't take jobs or start trips. A trip already running can finish, and pay already earned is still sent.";

/** Beside each driver's hours, which may be more than a week pays for. */
export const FLEET_HOURS_NOTE =
  "For each driver, only the first 40 hours in a week, Monday to Sunday, are paid.";

export const PAYMENT_RETURNED_TEXT = "The bank returned a payment. Check your bank details.";

/** Where a driver's week of pay is, each part with its amount. */
function weekLines({
  transfers,
  returned,
  not_sent,
  went_to_overpaid,
  currency,
}: DriverWeek): string[] {
  const money = (value: string) => formatMoneyExact(value, currency);
  return [
    ...transfers.map(({ status, amount, transfer_amount, paid_at }) => {
      const words = status === "paid" ? `Paid ${formatDate(paid_at)}` : "Being sent";
      // One transfer can pay several weeks: the bank statement shows the whole of it.
      const whole =
        Number(transfer_amount) === Number(amount)
          ? ""
          : `, part of a ${money(transfer_amount)} transfer`;
      return `${money(amount)} · ${words}${whole}`;
    }),
    ...(Number(returned) > 0 ? [`${money(returned)} · Returned by the bank, not paid yet`] : []),
    ...(Number(not_sent) > 0 ? [`${money(not_sent)} · Not sent yet`] : []),
    ...(Number(went_to_overpaid) > 0
      ? [`${money(went_to_overpaid)} · Not sent: it settled an earlier overpayment`]
      : []),
  ];
}

/** The fleet's money: each week, newest first, with every driver's hours and pay. */
export function presentFleetPay({ weeks, overpaid }: FleetPay) {
  const byWeek = Map.groupBy(weeks, (week) => week.week_start);
  return {
    weeks: [...byWeek].map(([start, drivers]) => ({
      key: start,
      title: `Week of ${formatDate(start)}`,
      drivers: drivers.map((week) => ({
        key: `${week.driver_profile_id}:${week.currency}`,
        name: week.full_name,
        hours: formatDuration(week.seconds),
        lines: weekLines(week),
      })),
    })),
    overpaid: overpaid.map((row) => ({
      key: `${row.driver_profile_id}:${row.currency}`,
      text: `We paid you ${formatMoneyExact(row.amount, row.currency)} too much for ${row.full_name}'s jobs. It comes off your next pay for ${row.full_name}.`,
    })),
  };
}
