import type { components } from "@/lib/api/schema";

export type CampaignStatus = components["schemas"]["AdvertiserCampaignRead"]["status"];

export const CAMPAIGN_STATUSES: readonly CampaignStatus[] = [
  "draft",
  "pending_review",
  "approved",
  "rejected",
  "active",
  "paused",
  "finished",
  "cancelled",
] as const;

export const statusLabel: Record<CampaignStatus, string> = {
  draft: "Draft",
  pending_review: "In review",
  approved: "Approved",
  rejected: "Changes requested",
  active: "Running",
  paused: "Paused",
  finished: "Finished",
  cancelled: "Cancelled",
};

export const statusTone: Record<CampaignStatus, "default" | "amber" | "cyan" | "green" | "coral"> =
  {
    draft: "default",
    pending_review: "amber",
    approved: "cyan",
    rejected: "coral",
    active: "green",
    paused: "amber",
    finished: "default",
    cancelled: "coral",
  };

export function isCampaignStatus(value: string): value is CampaignStatus {
  return (CAMPAIGN_STATUSES as readonly string[]).includes(value);
}

/** Advertiser words for a campaign change request; staff words never reach this page. */
const changeStatusLabel: Record<string, string> = {
  pending_admin: "In review",
  pending_funding: "Approved, being finished",
  applied: "Applied",
  // A refused change is final; the advertiser can ask for a new one.
  rejected: "Not approved",
};

export function advertiserStatus(value: string): string {
  return (
    changeStatusLabel[value] ??
    statusLabel[value as CampaignStatus] ??
    ({ pending: "Waiting" } as Record<string, string>)[value] ??
    "Status unavailable"
  );
}

const reportKindLabel: Record<string, string> = {
  weekly: "Weekly report",
  final: "Final report",
  custom: "Custom report",
  issued: "Issued report",
};

export function advertiserReportKind(kind: string): string {
  return reportKindLabel[kind] ?? "Report";
}
