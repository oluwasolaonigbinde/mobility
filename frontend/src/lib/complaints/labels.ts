import type { components } from "@/lib/api/schema";

export type ComplaintCategory = components["schemas"]["ComplaintCategory"];
export type ComplaintStatus = components["schemas"]["ComplaintStatus"];
export type ComplaintParty = "driver" | "advertiser";

/**
 * Neutral default categories (Batch E). The client has not supplied a list;
 * the server holds the same set and decides which apply to each account.
 */
export const CATEGORY_LABELS: Record<ComplaintCategory, string> = {
  pay_or_payout: "Pay or payouts",
  trip_or_tracking: "Trips and tracking",
  campaign_or_job: "A campaign or job",
  campaign_cancellation: "Cancellation request",
  billing_or_invoice: "Billing or invoices",
  account: "My account",
  other: "Something else",
};

export const PARTY_CATEGORIES: Record<ComplaintParty, ComplaintCategory[]> = {
  driver: ["pay_or_payout", "trip_or_tracking", "campaign_or_job", "account", "other"],
  advertiser: ["campaign_or_job", "billing_or_invoice", "account", "other"],
};

/** Complainant-facing status: who the conversation is waiting on. */
export const COMPLAINANT_STATUS: Record<ComplaintStatus, { label: string; tone: Tone }> = {
  open: { label: "With Customer Service", tone: "amber" },
  answered: { label: "Terrax Media replied", tone: "cyan" },
  resolved: { label: "Resolved", tone: "default" },
};

/** Staff words for a conversation's topic (the complainant's own words are CATEGORY_LABELS). */
export const STAFF_TOPIC: Record<ComplaintCategory, string> = {
  pay_or_payout: "Pay",
  trip_or_tracking: "Trips",
  campaign_or_job: "Campaign or job",
  campaign_cancellation: "Cancellation request",
  billing_or_invoice: "Billing",
  account: "Account",
  other: "Other",
};

/**
 * Staff words for a conversation's state: one of the Inbox's three words, Open (Customer
 * Service's to answer), Waiting or Closed, and what is shown, which says who it waits on.
 */
export function staffConversationStatus(conversation: {
  status: ComplaintStatus;
  with_operations?: boolean | null;
}): { word: "Open" | "Waiting" | "Closed"; label: string } {
  if (conversation.status === "resolved") return { word: "Closed", label: "Closed" };
  if (conversation.with_operations) return { word: "Waiting", label: "Waiting on Operations" };
  if (conversation.status === "answered")
    return { word: "Waiting", label: "Waiting on the customer" };
  return { word: "Open", label: "Open" };
}

type Tone = "default" | "amber" | "cyan" | "green" | "coral";

export const SENDER_LABELS = {
  you: "You",
  your_team: "Someone in your team",
  terrax_media: "Terrax Media",
} as const;
