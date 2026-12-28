import { hrefWith } from "@/lib/staff/query";

/** Driver payouts' tabs and the address-bar values its lists read. */
export const PAYOUT_TABS = [
  { id: "to-pay", label: "To pay", sources: ["to_pay"] },
  { id: "paid", label: "Paid", sources: [] },
  { id: "problems", label: "Problems", sources: ["failed_payments", "payment_alerts"] },
  { id: "corrections", label: "Corrections", sources: ["corrections"] },
  { id: "bank-checks", label: "Bank checks", sources: ["bank_checks"] },
] as const;
export type PayoutTab = (typeof PAYOUT_TABS)[number]["id"];

/** Every value comes from the address bar, so each is checked before use. */
export type PayoutQuery = {
  tab?: string;
  q?: string;
  show?: string;
  month?: string;
  status?: string;
  driver?: string;
  offset?: string;
  /** Problems: each list pages on its own. */
  failed_offset?: string;
  alerts_offset?: string;
  sending_offset?: string;
  /** Bank checks: the fleets page on their own. */
  fleets_offset?: string;
};

/** A Driver payouts address with only the values given. */
export const payoutsHref = (values: Record<string, string | number | undefined>) =>
  hrefWith("/admin/finance/payouts", values);
