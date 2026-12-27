/**
 * The driver Jobs page's rules, shared by the website's `driver/(portal)/assignments`
 * page and the driver app's Jobs screen: status chips, how jobs are grouped and
 * ordered, what each job card says, the one next step per status, the photo task and
 * the action error wording.
 */
import type { components } from "@/lib/api/schema";
import { installationViewLabel } from "@/lib/assignments/installation-views";
import {
  START_TRIP,
  TRIPS_PAUSED,
  VIEW_LIVE_TRIP,
  type DriverAction,
} from "@/lib/driver/campaign-journey";
import { frozenJob } from "@/lib/driver/frozen-job";
import type { DriverWorkBlock } from "@/lib/driver/profile-views";
import { documentsLink, fleetNote, workBlockLine } from "@/lib/driver/profile-views";
import { PAY_DAY, WEEKLY_PAY_RULE, weeklyPayAmount } from "@/lib/driver/weekly-pay";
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

/** Current (running first, then accepted by campaign start, undated last), offers, past (newest end first). */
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
  const past = items
    .filter((item) => !CURRENT.includes(item.status) && !OFFERS.includes(item.status))
    .sort((a, b) => Date.parse(pastJobEnd(b).at) - Date.parse(pastJobEnd(a).at));
  return { current, offers, past };
}

/** How many past jobs show before the rest are asked for. */
export const PAST_JOBS_SHOWN = 5;

/** The page's title when a link opens one job alone. */
export function jobTitle({ status }: Pick<DriverAssignment, "status">): string {
  return OFFERS.includes(status) ? "Job offer" : CURRENT.includes(status) ? "Your job" : "Past job";
}

/** The weekly amount, then what earns it. The pay day is only for a job that hasn't started. */
export function jobPay(a: Pick<DriverAssignment, "status" | "offer_terms">): {
  amount: string;
  rule: string | null;
} {
  const amount = weeklyPayAmount(a.offer_terms);
  if (!amount) return { amount: "Pay terms unavailable", rule: null };
  return {
    amount,
    rule:
      a.status === "active"
        ? WEEKLY_PAY_RULE
        : a.status === "offered" || a.status === "accepted"
          ? `${WEEKLY_PAY_RULE} ${PAY_DAY}`
          : null,
  };
}

export function jobDatesLine(a: DriverAssignment): string {
  const terms = frozenJob(a.offer_terms);
  const endsAt = a.ends_at ?? terms.endAt;
  return terms.startAt && endsAt
    ? `${formatDateRange(terms.startAt, endsAt)}${endClock(endsAt)}`
    : "Job dates unavailable";
}

/** The server refuses an offer without its full terms. */
export function canAcceptOffer(a: Pick<DriverAssignment, "offer_terms" | "offer_terms_sha256">) {
  return Boolean(a.offer_terms && a.offer_terms_sha256);
}

export const OFFER_INCOMPLETE =
  "This offer is missing its pay or dates, so you can't accept it. Contact Terrax Media.";

/** When an open offer runs out. */
export function answerBy(a: Pick<DriverAssignment, "status" | "expires_at">): string | null {
  return a.status === "offered" && a.expires_at
    ? `Answer by ${formatDayTime(a.expires_at)}.`
    : null;
}

export const OFFER_EXTENSION_NOTE =
  "If the campaign is extended, your job continues. You can choose to stop on your original date.";

/** Said once a driver has stopped a job at once. */
export const JOB_ENDED = "Your job has ended. Trips you already drove are still paid.";

/** What a job carried on to a later date says, and the stop it still offers. */
export type JobExtensionView = {
  jobId: string;
  message: string;
  /** `button` on the page; `label` in the question it opens. */
  stop: {
    button: string;
    label: string;
    until: string;
    confirm: string;
    stopsAt: string | null;
  } | null;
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
    message: `${runs}, at the same weekly pay.`,
    stop: {
      button: day ? `Stop on ${day} instead` : "Stop now instead",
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

const STILL_DRIVING = "You can still drive and earn.";
const TAKE_PHOTOS = "Take one photo of each side of the car and a close-up of the advert.";

export interface PhotoTask {
  line: string;
  /** Nothing to photograph until the car is fitted: the form waits behind a button. */
  afterFitting: boolean;
}

/** What a job card says under the car, the photos it asks for, and the way to its trip. */
export function jobCardState({
  a,
  evidence,
  activeId,
  photoStatus,
  tripsPaused,
  onTrip,
  now,
}: {
  a: DriverAssignment;
  evidence: DriverInstallationEvidence | undefined;
  activeId?: string;
  photoStatus?: string;
  /** No new trip can start on the running job for now. */
  tripsPaused?: boolean;
  /** A trip is running now. */
  onTrip?: boolean;
  now: number;
}): { sentence: string | null; photos: PhotoTask | null; drive: DriverAction | null } {
  if (!CURRENT.includes(a.status)) return { sentence: null, photos: null, drive: null };
  const approved =
    evidence?.status === "approved" &&
    (!evidence.approved_until || Date.parse(evidence.approved_until) > now);
  const lapsed = evidence?.status === "expired" || (evidence?.status === "approved" && !approved);
  const running = a.status === "active" && a.id === activeId;
  // The server's word: photos approved earlier still count while newer ones are checked.
  const mayDrive = running && photoStatus === "ready";
  const blocked = running && photoStatus === "installation_required";
  const driving = !mayDrive ? "" : tripsPaused ? TRIPS_PAUSED : STILL_DRIVING;

  const newDesign = Boolean(a.new_design);
  const firstFitting = Boolean(a.fitting) && !evidence;
  const asked = evidence?.status !== "pending_review" && (!approved || blocked || newDesign);
  const photos = asked
    ? {
        line: photoLine({ evidence, lapsed, blocked, driving }),
        afterFitting: firstFitting || (approved && !blocked),
      }
    : null;

  const sentences: string[] = [];
  if (evidence?.status === "pending_review")
    sentences.push("Terrax Media is checking your photos.", driving);
  else if (a.fitting && firstFitting) sentences.push(fittingSentence(a.fitting, newDesign));
  else if (approved && a.status === "accepted")
    sentences.push("Your photos are approved. Terrax Media will confirm when to start.");
  else if (mayDrive && tripsPaused && evidence?.status !== "rejected") sentences.push(TRIPS_PAUSED);
  else if (approved && !mayDrive && !blocked)
    sentences.push("You can't start a trip on this job right now. Contact Terrax Media.");
  if (newDesign && !firstFitting && (approved || lapsed))
    sentences.push("Your car is getting a new design. We’ll contact you to arrange the fitting.");
  return {
    sentence: sentences.filter(Boolean).join(" ") || null,
    photos,
    drive: running && onTrip ? VIEW_LIVE_TRIP : mayDrive && !tripsPaused ? START_TRIP : null,
  };
}

/** Why the photos are asked for, then what to take. */
function photoLine({
  evidence,
  lapsed,
  blocked,
  driving,
}: {
  evidence: DriverInstallationEvidence | undefined;
  lapsed: boolean;
  blocked: boolean;
  driving: string;
}): string {
  const cannotStart = blocked
    ? "You can't start a trip until Terrax Media approves new photos."
    : "";
  if (evidence?.status === "rejected") {
    const reason = evidence.rejection_reason?.trim();
    const refused = reason
      ? `Your photos weren't approved: ${reason}${/[.!?]$/.test(reason) ? "" : "."}`
      : "Your photos weren't approved. Take new ones.";
    return [refused, cannotStart || driving].filter(Boolean).join(" ");
  }
  return [cannotStart || (lapsed ? "New photos are due." : ""), TAKE_PHOTOS]
    .filter(Boolean)
    .join(" ");
}

/** What a driver without any jobs is told, or one whose fleet keeps them from work. */
export interface JobsNote {
  text: string;
  /** The link to what must be sent in Profile first. */
  link: string | null;
}

export const NO_JOBS_YET =
  "No jobs yet. You'll get a notification when Terrax Media offers you one.";

/**
 * Why no offer can come (REQ-429). Beside a list of jobs only the fleet's part is said:
 * the rest is on Home and Profile. Null when the profile has nothing against work.
 */
export function jobsNote(
  profile: { onboarding_status?: string; work_blocks: readonly DriverWorkBlock[] },
  hasJobs: boolean,
): JobsNote | null {
  const { onboarding_status: status, work_blocks: blocks } = profile;
  const fleet = fleetNote(blocks);
  if (hasJobs || fleet) return fleet ? { text: fleet, link: null } : null;
  if (status === "suspended")
    return { text: "Your account is suspended, so you can't take jobs.", link: null };
  const text = workBlockLine(blocks);
  return text ? { text, link: documentsLink(blocks) } : null;
}

/** When a past job ended, and whether that was the job's own end. */
function pastJobEnd(a: DriverAssignment): { at: string; ended: boolean; ranUntil: boolean } {
  const ranUntil = a.status === "finished" ? (a.ends_at ?? a.campaign?.end_at) : undefined;
  const endedAt = ranUntil ?? a.deactivated_at ?? a.cancelled_at ?? a.declined_at ?? a.expired_at;
  return {
    at: endedAt ?? a.activated_at ?? a.accepted_at ?? a.offered_at,
    ended: Boolean(endedAt),
    ranUntil: Boolean(ranUntil),
  };
}

/** A past job's row ("Finished 17 Oct 2026, 08:14"), and what it adds when opened. */
export function pastJob(a: DriverAssignment): { ended: boolean; row: string; facts: string[] } {
  const { at, ended, ranUntil } = pastJobEnd(a);
  const startedAt = a.activated_at ?? a.accepted_at ?? a.offered_at;
  const started = `${a.activated_at ? "Started" : a.accepted_at ? "Accepted" : "Offered"} ${formatDate(startedAt)}`;
  return {
    ended,
    row: ended
      ? `${assignmentStatusMeta[a.status].label} ${formatDate(at)}${ranUntil ? endClock(at) : ""}`
      : started,
    facts: [
      ...(ended ? [started] : []),
      `Car ${a.vehicle?.plate_number ?? "—"}`,
      ...(a.status === "finished" && a.stopped ? ["You chose to stop"] : []),
    ],
  };
}

export type AssignmentAction = "accept" | "decline" | "deactivate";

/** A button that changes the job, and its words while it does. */
export interface AssignmentStep {
  action: AssignmentAction;
  label: string;
  pendingLabel: string;
}

const nextStep: Partial<Record<DriverAssignmentStatus, AssignmentStep>> = {
  offered: { action: "accept", label: "Accept offer", pendingLabel: "Accepting…" },
  active: { action: "deactivate", label: "Stop this job", pendingLabel: "Stopping…" },
};

export const DECLINE_OFFER: AssignmentStep = {
  action: "decline",
  label: "Decline offer",
  pendingLabel: "Declining…",
};

/** What the driver is asked before a step that can't be undone. */
export function assignmentQuestion(action: "decline" | "deactivate", campaignName: string) {
  return action === "decline"
    ? {
        title: `Decline ${campaignName}?`,
        description: "You can't accept this offer afterwards.",
        cancelLabel: "Keep this offer",
        confirmLabel: DECLINE_OFFER.label,
      }
    : {
        title: `Stop ${campaignName}?`,
        description:
          "You stop earning from this job and can't record trips for it. Ask Terrax Media if you want it back.",
        cancelLabel: "Keep this job",
        confirmLabel: "Stop job",
      };
}

/** The job's primary action, if any; an offer without complete pay terms has none. */
export function assignmentNextStep(status: DriverAssignmentStatus, canAccept = true) {
  return status === "offered" && !canAccept ? undefined : nextStep[status];
}

export const INVALID_ASSIGNMENT_MESSAGE = "Something went wrong. Refresh and try again.";
export const SERVER_UNREACHABLE_MESSAGE =
  "We couldn't confirm this was saved. Refresh to check before trying again.";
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
