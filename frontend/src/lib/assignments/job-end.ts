import type { components } from "@/lib/api/schema";
import { shortDay } from "@/lib/staff/format";

type Job = components["schemas"]["CampaignAssignmentRead"];

const REASONS: Record<NonNullable<Job["early_end"]>, string> = {
  stopped: "Stopped by driver",
  booked_elsewhere: "Not carried on: booked elsewhere",
  different_weekly_pay: "Not carried on: different weekly pay",
  not_enough_driver_pay: "Not carried on: not enough driver pay",
};

/** A job that ends before its campaign: when, and why while something keeps it from going on. */
export function earlyEndLine(
  job: Pick<Job, "status" | "ends_at" | "early_end" | "campaign">,
): string | null {
  const live = ["accepted", "active", "finished"].includes(job.status);
  if (!live || !job.ends_at || !job.campaign?.end_at) return null;
  if (Date.parse(job.ends_at) >= Date.parse(job.campaign.end_at)) return null;
  const ends = `${job.status === "finished" ? "Ended" : "Ends"} ${shortDay(job.ends_at)}`;
  return job.early_end ? `${ends} · ${REASONS[job.early_end]}` : ends;
}
