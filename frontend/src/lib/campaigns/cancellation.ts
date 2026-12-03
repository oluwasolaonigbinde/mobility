/** Campaign statuses the backend can cancel; others are refused or already finished. */
export function isCancellableCampaign(status: string) {
  return ["approved", "active", "paused"].includes(status);
}

/**
 * Why nothing more can be decided for a campaign's artwork or photos: the server refuses
 * every review decision once it is cancelled or has ended.
 */
export function campaignClosed(status: string | null | undefined): string | undefined {
  if (status === "cancelled") return "This campaign was cancelled.";
  if (status === "finished" || status === "completed") return "This campaign has ended.";
  return undefined;
}
