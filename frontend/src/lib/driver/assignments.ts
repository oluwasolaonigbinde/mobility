/**
 * The driver Jobs page's rules, shared by the website's `driver/(portal)/assignments`
 * page and the driver app's Jobs screen: status chips, how jobs are grouped and
 * ordered, what each job card says, the one next step per status, the photo task and
 * the action error wording.
 */
import type { components } from "@/lib/api/schema";
import { installationViewLabel } from "@/lib/assignments/installation-views";
import { TRIPS_PAUSED } from "@/lib/driver/campaign-journey";
import { frozenJob } from "@/lib/driver/frozen-job";
import { weeklyPayText } from "@/lib/driver/weekly-pay";
import { endClock, formatDate, formatDateRange, formatDayTime, formatEnd } from "@/lib/format";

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
  return terms.startAt && endsAt
    ? `${formatDateRange(terms.startAt, endsAt)}${endClock(endsAt)}`
    : "Job dates unavailable";
}

export const OFFER_EXTENSION_NOTE =
  "If the campaign is extended, your job continues. You can choose to stop on your original date.";

/** Said once a driver has stopped a job at once. */
export const JOB_ENDED = "Your job has ended. Trips you already drove are still paid.";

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
  const ends = formatEnd(a.ends_at);
  if (a.stopped)
    return {
      jobId: a.id,
      message: `You chose to stop, so your job ends on ${ends}. Changed your mind? Contact Terrax Media before then: they can only send you a new offer.`,
      stop: null,
    };
  if (!a.stop_option) return null;
  const { stops_at: stopsAt, until } = a.stop_option;
  const day = stopsAt ? formatEnd(stopsAt) : null;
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
      confirm: `Your job will end ${day ? `on ${day}` : "now"}. You earn nothing from it after that. You can't undo this${
        day
          ? " yourself: Terrax Media can only send you a new offer, before the job ends."
          : ", and Terrax Media can't offer you this campaign again."
      }`,
      stopsAt,
    },
  };
}

/** Leaving a running job at once: not while, or after, the driver can end it on an agreed date. */
export function canLeaveJob(a: Pick<DriverAssignment, "status" | "stopped" | "stop_option">) {
  return a.status === "active" && !a.stopped && !a.stop_option;
}

/** What will be fitted and when, for a job still waiting for its first wrap. */
function fittingSentence(
  { state, fit_by }: NonNullable<DriverAssignment["fitting"]>,
  newDesign: boolean,
): string {
  if (state === "late")
    return `Your fitting is late. We’ll contact you${newDesign ? " to fit the new design" : ""}.`;
  return state === "waiting" && fit_by
    ? `${newDesign ? "The new design" : "Your wrap"} will be fitted by ${formatDayTime(fit_by)}. We’ll contact you to arrange it.`
    : `We’ll fit ${newDesign ? "the new design" : "your wrap"} once the campaign is ready.`;
}

const DRIVE_NOW = "Start your trip on the Home tab.";

/** What a job card says first, and whether it sends the driver to Home to drive. */
export function jobCardState({
  a,
  policy,
  evidence,
  activeId,
  photoStatus,
  tripsPaused,
  now,
}: {
  a: DriverAssignment;
  policy: InstallationEvidencePolicy;
  evidence: DriverInstallationEvidence | undefined;
  activeId?: string;
  photoStatus?: string;
  /** No new trip can start on the running job for now. */
  tripsPaused?: boolean;
  now: number;
}): { sentence: string; readyToDrive: boolean } {
  const installationApproved =
    evidence?.status === "approved" &&
    (!evidence.approved_until || Date.parse(evidence.approved_until) > now);
  const needsInstallation =
    ["accepted", "active", "deactivated"].includes(a.status) &&
    ((!installationApproved && evidence?.status !== "pending_review") ||
      (a.id === activeId && photoStatus === "installation_required"));
  // The server's word: photos approved earlier still count while newer ones are checked.
  const mayDrive = a.status === "active" && a.id === activeId && photoStatus === "ready";
  const readyToDrive = mayDrive && !tripsPaused;
  const fitting = a.fitting ? `${fittingSentence(a.fitting, Boolean(a.new_design))} ` : "";
  const count = `${policy.required_views.length} photos`;
  const photos = `${count} of the advert on your car.`;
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
  else if (mayDrive) sentence = tripsPaused ? TRIPS_PAUSED : `You’re ready to drive. ${DRIVE_NOW}`;
  if (mayDrive && (evidence?.status === "pending_review" || evidence?.status === "rejected"))
    sentence = `${sentence} ${tripsPaused ? TRIPS_PAUSED : `You can still drive and earn. ${DRIVE_NOW}`}`;
  if (
    a.new_design &&
    ["accepted", "active"].includes(a.status) &&
    evidence &&
    ["approved", "expired"].includes(evidence.status)
  )
    sentence = `${sentence} Your car is getting a new design. We’ll contact you to arrange the fitting. After the fitting, send ${count} of the new design.`;
  return { sentence, readyToDrive };
}

/** A past job's one-line summary and its longer dated sentence. */
export function pastJobDates(a: DriverAssignment): {
  ended: boolean;
  summary: string;
  detail: string;
} {
  const ranUntil = a.status === "finished" ? (a.ends_at ?? a.campaign?.end_at) : undefined;
  const endedAt = ranUntil ?? a.deactivated_at ?? a.cancelled_at ?? a.declined_at ?? a.expired_at;
  const startedAt = a.activated_at ?? a.accepted_at ?? a.offered_at;
  const started = a.activated_at ? "Started" : a.accepted_at ? "Accepted" : "Offered";
  const chosen = a.status === "finished" && a.stopped ? " · You chose to stop" : "";
  const summary = endedAt
    ? `${assignmentStatusMeta[a.status].label} ${formatDate(endedAt)}${ranUntil ? endClock(ranUntil) : ""}${chosen}`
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

/** What the driver is asked while the car may wear either design; no answer is preselected. */
export const WHICH_DESIGN = "Which design is on your car in these photos?";
export const WHICH_DESIGN_MISSING = "Choose which design is on your car in these photos.";

/** What a job's pictures and areas need, and nothing else of its offer terms. */
export const jobVisual = (a: DriverAssignment) => ({
  id: a.id,
  job: frozenJob(a.offer_terms),
  designs: jobDesigns(a),
});

const OLD_DESIGN = "The old design";
const NEW_DESIGN = "The new design";

/**
 * The job's designs, named only when a new one is replacing the other. A car without a
 * wrap yet gets the new one, so that comes first and says so.
 */
export function jobDesigns(
  a: Pick<DriverAssignment, "status" | "fitting" | "car_design" | "new_design"> | null,
) {
  if (!a?.new_design) return [{ title: "The advert on your car", design: a?.car_design ?? null }];
  const old = { title: OLD_DESIGN, design: a.car_design };
  return a.status === "offered" || a.fitting
    ? [{ title: `${NEW_DESIGN} will go on your car`, design: a.new_design }, old]
    : [old, { title: NEW_DESIGN, design: a.new_design }];
}

/** The answers to WHICH_DESIGN; none while the car can wear only one design. */
export function designChoices(a: Pick<DriverAssignment, "car_design" | "new_design">) {
  if (!a.new_design) return [];
  return [
    ...(a.car_design ? [{ id: a.car_design.id, label: OLD_DESIGN }] : []),
    { id: a.new_design.id, label: NEW_DESIGN },
  ];
}

/** The weekly installation photo task on one job card. */
export function installationPhotoTask({
  status,
  latestEvidenceStatus,
  approvedUntil,
  newDesign,
  now,
}: {
  status: string;
  latestEvidenceStatus?: string;
  approvedUntil?: string;
  /** A new design is replacing the one on the car. */
  newDesign: boolean;
  now: number;
}) {
  const maySubmit = ["accepted", "active", "deactivated"].includes(status);
  const approved =
    latestEvidenceStatus === "approved" &&
    (!approvedUntil || new Date(approvedUntil).getTime() > now);
  const prompt = approved
    ? "When the new design is on your car, take one photo of each side of the car."
    : latestEvidenceStatus === "expired"
      ? "New photos are due. Take one photo of each side of the car."
      : latestEvidenceStatus === "rejected"
        ? "Your last photos weren't approved. Take new ones of each side of the car."
        : "Take one photo of each side of the car so Terrax Media can approve the advert.";
  const showUpload = latestEvidenceStatus !== "pending_review" && (!approved || newDesign);
  return { maySubmit, showUpload, prompt };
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
