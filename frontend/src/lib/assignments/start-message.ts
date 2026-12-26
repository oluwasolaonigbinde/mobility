import type { components } from "@/lib/api/schema";
import { formatDayTime } from "@/lib/format";

type Fitting = components["schemas"]["AssignmentFittingRead"];

/** Why an accepted job's wrap can't be fitted yet. */
const FITTING_BLOCKS: Record<NonNullable<Fitting["block"]>, string> = {
  payment: "Waiting for payment or funding approval",
  cancellation_window: "Waiting for the 24-hour cancellation window",
  not_started: "Production not started",
  photos_rejected: "Photos not approved, waiting for new ones",
};

/**
 * "Fit by Mon 28 Dec, 14:05 · Waiting for payment or funding approval": the time, and what
 * holds the fitting up. A new design is named; replacing one on the car has no time.
 */
export function fittingLine({ fit_by, block, new_design }: Fitting): string {
  const fit = new_design ? "Fit the new design" : "Fit";
  return [fit_by ? `${fit} by ${formatDayTime(fit_by)}` : fit, block && FITTING_BLOCKS[block]]
    .filter(Boolean)
    .join(" · ");
}

/** The same, led by "Late" where no chip beside it says so. */
export function fittingStatus(fitting: Fitting): string {
  return `${fitting.late ? "Late · " : ""}${fittingLine(fitting)}`;
}

/** The chip of a running job whose car can't start new trips. */
export const TRIPS_STOPPED = "New trips stopped";

/** Why it can't; the same things hold back a job that has not started. */
export const TRIP_STOPS = {
  payment: "Waiting for the advertiser's payment",
  no_price: "Campaign price is ₦0",
  approval: "Waiting for funding approval",
  driver_pay: "Driver pay limit too low. Finance raises it on the Money tab",
} satisfies Record<
  NonNullable<components["schemas"]["CampaignAssignmentRead"]["trips_stopped_by"]>,
  string
>;

/** The offer, its acceptance and the start share this refusal (D230). */
export const DRIVER_WEEKLY_AMOUNT_CONFLICT =
  "This driver's other job pays a different weekly amount. Offer again when that job has ended.";

/** Why a job can't start, as a sentence saying what is missing. */
export const JOB_START_REFUSALS: Readonly<Record<string, string>> = {
  CAMPAIGN_REVIEW_APPROVAL_REQUIRED: "Approve the campaign first.",
  PRODUCTION_FINANCIAL_AUTHORITY_REQUIRED: "Start production for this campaign first.",
  CAMPAIGN_NOT_ACTIVE: "The campaign isn't running yet.",
  CAMPAIGN_PAUSED: "The campaign is paused.",
  CAMPAIGN_NOT_STARTED: "The campaign hasn't started yet.",
  CAMPAIGN_EXPIRED: "The campaign has ended.",
  DRIVER_PROFILE_NOT_ACTIVE: "The driver isn't active.",
  VEHICLE_NOT_ACTIVE: "The car isn't active.",
  VEHICLE_DRIVER_PROFILE_MISMATCH: "This car belongs to a different driver.",
  VEHICLE_APPROVAL_REQUIRED: "The car's documents need approving first.",
  ASSIGNMENT_ALREADY_ACTIVE: "This job has already started.",
  FROZEN_OFFER_TERMS_REQUIRED: "Send a new offer with the current artwork and pay terms.",
  APPROVED_CAMPAIGN_CREATIVE_REQUIRED: "Approve the artwork and send a new offer.",
  OFFER_CREATIVE_CHANGED: "Artwork has changed. Send a new offer.",
  FROZEN_PAYOUT_BINDING_REQUIRED: "Pay terms are missing. Send a new offer.",
  DRIVER_WEEKLY_AMOUNT_CONFLICT,
  ASSIGNMENT_FUNDING_REQUIRED: `${TRIP_STOPS.driver_pay}.`,
  NEW_WORK_NOT_FINANCIALLY_AUTHORIZED: `${TRIP_STOPS.driver_pay}.`,
  FULL_FUNDING_REQUIRED: "Waiting for the advertiser's payment.",
  CAMPAIGN_PRICE_ZERO: "The campaign's price is ₦0. Finance must add a debit note.",
  FUNDING_APPROVAL_REQUIRED: "Waiting for Finance's funding approval.",
  APPROVED_INSTALLATION_EVIDENCE_REQUIRED: "Installation photos must be approved first.",
  INSTALLATION_EVIDENCE_EXPIRED: "New installation photos are needed.",
};

/** Why a job waiting to start has not started, in a list's few words. */
export function jobBlocker(
  result:
    { ready?: boolean; blocker_code?: string | null; message?: string | null } | null | undefined,
): string {
  if (result?.ready) return "Ready to start";
  const words: Record<string, string> = {
    CAMPAIGN_NOT_ACTIVE: "Campaign not started",
    CAMPAIGN_NOT_STARTED: "Campaign not started",
    CAMPAIGN_PAUSED: "Campaign paused",
    CAMPAIGN_REVIEW_APPROVAL_REQUIRED: "Campaign not approved",
    PRODUCTION_FINANCIAL_AUTHORITY_REQUIRED: "Production not started",
    ASSIGNMENT_FUNDING_REQUIRED: TRIP_STOPS.driver_pay,
    NEW_WORK_NOT_FINANCIALLY_AUTHORIZED: TRIP_STOPS.driver_pay,
    FULL_FUNDING_REQUIRED: TRIP_STOPS.payment,
    CAMPAIGN_PRICE_ZERO: TRIP_STOPS.no_price,
    FUNDING_APPROVAL_REQUIRED: TRIP_STOPS.approval,
    INSTALLATION_EVIDENCE_EXPIRED: "Photos expired",
    APPROVED_INSTALLATION_EVIDENCE_REQUIRED: "Photos not approved",
    OFFER_CREATIVE_CHANGED: "Artwork changed",
    APPROVED_CAMPAIGN_CREATIVE_REQUIRED: "Artwork not approved",
    VEHICLE_APPROVAL_REQUIRED: "Car approval expired",
    VEHICLE_NOT_ACTIVE: "Car not active",
    DRIVER_PROFILE_NOT_ACTIVE: "Driver not active",
    DRIVER_PERSON_PAYEE_NOT_APPROVED: "Driver's documents not current",
    DRIVER_LOGIN_NOT_ACTIVE: "Driver's login not active",
    FROZEN_OFFER_TERMS_REQUIRED: "Offer out of date",
    FROZEN_PAYOUT_BINDING_REQUIRED: "Offer out of date",
    FROZEN_PAYOUT_TERMS_REQUIRED: "Offer out of date",
    VALID_ACTIVATION_SNAPSHOT_REQUIRED: "Offer out of date",
    INVALID_ASSIGNMENT_TRANSITION: "Job no longer accepted",
    CAMPAIGN_NOT_ACCEPTABLE: "Campaign not running",
    CAMPAIGN_NOT_ASSIGNABLE: "Campaign not running",
    CAMPAIGN_EXPIRED: "Campaign ended",
    ACTIVE_ASSIGNMENT_EXISTS_FOR_DRIVER: "Driver on another job",
    DRIVER_WEEKLY_AMOUNT_CONFLICT: "Other job pays differently",
    ACTIVE_ASSIGNMENT_EXISTS_FOR_VEHICLE: "Car on another job",
    MULTIPLE_ACTIVE_ASSIGNMENTS: "Car on another job",
    VEHICLE_DRIVER_PROFILE_MISMATCH: "Car belongs to another driver",
    ASSIGNMENT_ALREADY_ACTIVE: "Already started",
  };
  const code = result?.blocker_code ?? "";
  return (
    (Object.hasOwn(words, code) ? words[code] : undefined) ??
    (result?.message?.trim() || "Not ready")
  );
}
