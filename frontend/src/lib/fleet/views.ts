import type { components } from "@/lib/api/schema";

export type Fleet = components["schemas"]["FleetRead"];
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
