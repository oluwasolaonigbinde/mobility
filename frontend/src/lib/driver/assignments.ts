/**
 * The driver Jobs page's rules, shared by the website's `driver/(portal)/assignments`
 * page and the driver app's Jobs screen: status chips, how jobs are grouped and
 * ordered, what each job card says, the one next step per status, the photo task and
 * the action error wording.
 */
import type { components } from "@/lib/api/schema";
import { installationViewLabel } from "@/lib/assignments/installation-views";
import { frozenJob } from "@/lib/driver/frozen-job";
import { weeklyPayText } from "@/lib/driver/weekly-pay";
import { formatDate, formatDateRange, formatDayTime, formatLongDay } from "@/lib/format";

export type DriverAssignment = components["schemas"]["DriverCampaignAssignmentRead"];
export type DriverAssignmentStatus = DriverAssignment["status"];
export type InstallationEvidencePolicy = components["schemas"]["InstallationEvidencePolicyRead"];
export type DriverInstallationEvidence = components["schemas"]["DriverInstallationEvidenceRead"];
export type StatusTone = "default" | "amber" | "cyan" | "green" | "coral";

export const assignmentStatusMeta: Record<
  DriverAssignmentStatus,
  { label: string; tone: StatusTone }
> = {
  offered: { label: "Offer", tone: "cyan" },
  accepted: { label: "Accepted", tone: "amber" },
  declined: { label: "Declined", tone: "coral" },
  expired: { label: "Expired", tone: "default" },
  active: { label: "Running", tone: "green" },
  cancelled: { label: "Cancelled", tone: "coral" },
  finished: { label: "Finished", tone: "default" },
};

const CURRENT: DriverAssignmentStatus[] = ["active", "accepted"];
const OFFERS: DriverAssignmentStatus[] = ["offered"];

/** Current (running first, then accepted by campaign start, undated last), offers, past. */
export function groupAssignments(items: DriverAssignment[]) {
  const current = items
    .filter((item) => CURRENT.includes(item.status))
    .sort((a, b) => {
      if (a.status !== b.status) return a.status === "active" ? -1 : 1;
      if (a.status === "active") return 0;
      const aStart = a.campaign?.start_at ? Date.parse(a.campaign.start_at) : Infinity;
      const bStart = b.campaign?.start_at ? Date.parse(b.campaign.start_at) : Infinity;
      return aStart === bStart ? 0 : aStart < bStart ? -1 : 1;
    });
  const offers = items.filter((item) => OFFERS.includes(item.status));
  const past = items.filter(
    (item) => !CURRENT.includes(item.status) && !OFFERS.includes(item.status),
  );
  return { current, offers, past };
}

export function jobPayLine(a: DriverAssignment): string {
  return weeklyPayText(a.offer_terms) ?? "Pay terms unavailable";
}

export function jobDatesLine(a: DriverAssignment): string {
  const terms = frozenJob(a.offer_terms);
  const endsAt = a.ends_at ?? terms.endAt;
  return terms.startAt && endsAt ? formatDateRange(terms.startAt, endsAt) : "Job dates unavailable";
}

export const OFFER_EXTENSION_NOTE =
  "If the campaign is extended, your job continues. You can choose to stop on your original date.";

/** What a job carried on to a later date says, and the stop it still offers. */
export type JobExtensionView = {
  jobId: string;
  message: string;
  stop: { label: string; until: string; confirm: string; stopsAt: string | null } | null;
};

export function jobExtension(
  a: Pick<DriverAssignment, "id" | "status" | "campaign" | "ends_at" | "stopped" | "stop_option">,
): JobExtensionView | null {
  if (!CURRENT.includes(a.status) || !a.ends_at) return null;
  const ends = formatLongDay(a.ends_at);
  if (a.stopped)
    return {
      jobId: a.id,
      message: `You chose to stop, so your job ends on ${ends}. Changed your mind? Contact Terrax Media before then.`,
      stop: null,
    };
  if (!a.stop_option) return null;
  const { stops_at: stopsAt, until } = a.stop_option;
  const day = stopsAt ? formatLongDay(stopsAt) : null;
  // A later extension may have gone ahead without this job.
  const withCampaign =
    !a.campaign?.end_at || Date.parse(a.campaign.end_at) === Date.parse(a.ends_at);
  const runs = withCampaign
    ? `This campaign now runs to ${ends}, so your job does too`
    : `Your job now runs to ${ends}`;
  return {
    jobId: a.id,
    message: `${runs}, at the same weekly pay. You can stop ${day ? `on ${day}` : "now"} instead.`,
    stop: {
      label: day ? `Stop on ${day}` : "Stop now",
      until: `You can choose this until ${formatDayTime(until)}.`,
      confirm: `Your job will end ${day ? `on ${day}` : "now"}. You can't undo this.`,
      stopsAt,
    },
  };
}

/** Leaving a running job at once: not while, or after, the driver can end it on an agreed date. */
export function canLeaveJob(a: Pick<DriverAssignment, "status" | "stopped" | "stop_option">) {
  return a.status === "active" && !a.stopped && !a.stop_option;
}

/** When the wrap will be fitted, for a job still waiting for it. */
function fittingSentence({ state, fit_by }: NonNullable<DriverAssignment["fitting"]>): string {
  if (state === "late") return "Your fitting is late. We’ll contact you.";
  return state === "waiting" && fit_by
    ? `Your wrap will be fitted by ${formatDayTime(fit_by)}. We’ll contact you to arrange it.`
    : "We’ll fit your wrap once the campaign is ready.";
}

/** What a job card says first, and whether it sends the driver to Home to drive. */
export function jobCardState({
  a,
  policy,
  evidence,
  activeId,
  photoStatus,
  now,
}: {
  a: DriverAssignment;
  policy: InstallationEvidencePolicy;
  evidence: DriverInstallationEvidence | undefined;
  activeId?: string;
  photoStatus?: string;
  now: number;
}): { sentence: string; readyToDrive: boolean } {
  const installationApproved =
    evidence?.status === "approved" &&
    (!evidence.approved_until || Date.parse(evidence.approved_until) > now);
  const needsInstallation =
    ["accepted", "active", "deactivated"].includes(a.status) &&
    ((!installationApproved && evidence?.status !== "pending_review") ||
      (a.id === activeId && photoStatus === "installation_required"));
  const readyToDrive =
    a.status === "active" && a.id === activeId && photoStatus === "ready" && installationApproved;
  const fitting = a.fitting ? `${fittingSentence(a.fitting)} ` : "";
  const photos = `${policy.required_views.length} photos of the advert on your car.`;
  let sentence = "Open Home to check your next step.";
  if (a.status === "offered") sentence = "A new job for you. Take a look and decide.";
  else if (evidence?.status === "pending_review")
    sentence = "Terrax Media is checking your photos.";
  else if (evidence?.status === "rejected" && ["accepted", "active"].includes(a.status))
    sentence = "Your photos weren’t approved. Send clear new photos of the advert on your car.";
  else if (needsInstallation)
    sentence = fitting ? `${fitting}After the fitting, send ${photos}` : `Next, send ${photos}`;
  else if (a.status === "accepted")
    sentence = "Your photos are approved. Terrax Media will confirm when to start.";
  else if (readyToDrive) sentence = "You’re ready to drive. Start your trip on the Home tab.";
  return { sentence, readyToDrive };
}

/** A past job's one-line summary and its longer dated sentence. */
export function pastJobDates(a: DriverAssignment): {
  ended: boolean;
  summary: string;
  detail: string;
} {
  const endedAt =
    (a.status === "finished" ? (a.ends_at ?? a.campaign?.end_at) : undefined) ??
    a.deactivated_at ??
    a.cancelled_at ??
    a.declined_at ??
    a.expired_at;
  const startedAt = a.activated_at ?? a.accepted_at ?? a.offered_at;
  const started = a.activated_at ? "Started" : a.accepted_at ? "Accepted" : "Offered";
  const summary = endedAt
    ? `${assignmentStatusMeta[a.status].label} ${formatDate(endedAt)}`
    : `${started} ${formatDate(startedAt)}`;
  return {
    ended: Boolean(endedAt),
    summary,
    detail: `${started} ${formatDate(startedAt)}${endedAt ? ` – ${summary}` : ""}.`,
  };
}

export type AssignmentAction = "accept" | "decline" | "deactivate";

/** One primary next step per status — a driver mid-traffic gets one button. */
const nextStep: Partial<
  Record<
    DriverAssignmentStatus,
    { action: AssignmentAction; label: string; variant: "primary" | "ghost" | "danger" }
  >
> = {
  offered: { action: "accept", label: "Accept job", variant: "primary" },
  active: { action: "deactivate", label: "Stop this job", variant: "ghost" },
};

/** The job's primary action, if any; an offer without complete pay terms has none. */
export function assignmentNextStep(status: DriverAssignmentStatus, canAccept = true) {
  return status === "offered" && !canAccept ? undefined : nextStep[status];
}

export const INVALID_ASSIGNMENT_MESSAGE = "Something went wrong. Refresh and try again.";
export const SERVER_UNREACHABLE_MESSAGE = "Could not reach the server.";
export const ASSIGNMENT_ACTION_MESSAGES: Readonly<Record<string, string>> = {
  VEHICLE_APPROVAL_REQUIRED:
    "Your car isn't ready for this job. Check your documents in Profile or contact Terrax Media.",
  VEHICLE_BOOKED_FOR_THESE_DATES:
    "This car is already booked on another campaign for some of these dates. A car can only run one campaign at a time.",
  DRIVER_WEEKLY_AMOUNT_CONFLICT:
    "Your other job pays a different weekly amount. Ask Terrax Media to offer this job again when that one has ended.",
  JOB_STOP_CHANGED: "The date you can stop on has changed. Check the new date, then try again.",
  JOB_STOP_NOT_AVAILABLE:
    "This job can't be stopped early now. Contact Terrax Media if you need help.",
  // D221: an Active driver whose car or documents lapsed.
  VEHICLE_NOT_ACTIVE:
    "Your car isn't ready for this job. Check your documents in Profile or contact Terrax Media.",
  DRIVER_PERSON_PAYEE_NOT_APPROVED:
    "Your documents aren't currently approved for work. Check Profile.",
};

/** The weekly installation photo task on one job card. */
export function installationPhotoTask({
  status,
  latestEvidenceStatus,
  approvedUntil,
  now,
}: {
  status: string;
  latestEvidenceStatus?: string;
  approvedUntil?: string;
  now: number;
}) {
  const maySubmit = ["accepted", "active", "deactivated"].includes(status);
  const approved =
    latestEvidenceStatus === "approved" &&
    (!approvedUntil || new Date(approvedUntil).getTime() > now);
  const inReview = latestEvidenceStatus === "pending_review";
  const prompt =
    latestEvidenceStatus === "expired"
      ? "New photos are due. Take one photo of each side of the car."
      : latestEvidenceStatus === "rejected"
        ? "Your last photos weren't approved. Take new ones of each side of the car."
        : "Take one photo of each side of the car so Terrax Media can approve the advert.";
  return { maySubmit, approved, inReview, showUpload: !inReview && !approved, prompt };
}

/** The views still without a photo, named before anything is uploaded; null when none. */
export function missingPhotosMessage(
  requiredViews: string[],
  hasPhoto: (view: string) => boolean,
): string | null {
  const missing = requiredViews.filter((view) => !hasPhoto(view));
  return missing.length
    ? `Add these photos before sending: ${missing.map(installationViewLabel).join(", ")}.`
    : null;
}

export const INSTALLATION_PHOTOS_SENT = "Photos sent to Terrax Media for review.";
export const INSTALLATION_PHOTOS_NOT_SENT = "Photos could not be sent.";
