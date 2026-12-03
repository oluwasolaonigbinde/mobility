import type { ChipTone } from "@/components/staff/chips";

/** A campaign's state in staff words, the same on the campaign and company pages. */
export const CAMPAIGN_STATUS: Record<string, { label: string; tone?: ChipTone }> = {
  draft: { label: "Draft" },
  pending_review: { label: "In review", tone: "gold" },
  approved: { label: "Approved" },
  active: { label: "Active", tone: "green" },
  paused: { label: "Paused", tone: "gold" },
  finished: { label: "Ended" },
  cancelled: { label: "Cancelled", tone: "red" },
  rejected: { label: "Changes asked", tone: "red" },
};
