import { z } from "zod";
import type { components } from "@/lib/api/schema";
import { usualAreasSchema } from "@/lib/driver/usual-areas";

/**
 * The driver Profile's labels and rules (REQ-343 stage 4), shared by the website's
 * `driver/(portal)/profile/` and the driver app: account and car status words, the
 * details form's checks, and the phone verification state.
 */

export const ACCOUNT_LABELS: Record<string, string> = {
  active: "Active",
  pending: "Being reviewed",
  suspended: "Suspended",
  rejected: "Not approved",
};

/** Terrax Media has closed this account to work; only they can open it again. */
export const accountClosed = (status: string) => status === "suspended" || status === "rejected";
export const ACCOUNT_CLOSED_NOTE = "You can't take jobs or start trips.";

type Painting = components["schemas"]["PaintingProgressRead"];

/** "7 of 12 for a free car painting", or "1 of 12 for the next free car painting (1 done)":
 * the staff driver record's words too. */
export function paintingCount({ campaigns, needed, painted }: Painting): string {
  return `${campaigns} of ${needed} for ${painted ? `the next free car painting (${painted} done)` : "a free car painting"}`;
}

export const PAINTING_EARNED = "Free car painting earned";

/** The driver's own line, and what happens next once a painting is earned. */
export function paintingLines(painting: Painting): string[] {
  return [
    `Completed campaigns: ${paintingCount(painting)}`,
    ...(painting.due_milestone ? [`${PAINTING_EARNED}. We'll contact you to arrange it.`] : []),
  ];
}

type Vehicle = components["schemas"]["VehicleRead"];

/** Why a car can't work, on its Profile badge (D221). */
const CAR_BLOCK_LABELS: Record<NonNullable<Vehicle["work_block"]>, string> = {
  car_in_review: "Being reviewed",
  car_approval_expired: "Approval expired",
  car_rejected: "Not accepted",
  no_approved_car: "Not approved",
};

/**
 * Why a car can't work, for its Profile badge; null when it can. From the server's one rule
 * (`work_ready` / `work_block`), never from the stored status alone: a car whose approval
 * ended reads "Approval expired" even before the expiry check marks it. A car staff took
 * out of use says so.
 */
export function vehicleBadge(
  vehicle: Pick<Vehicle, "status" | "work_ready" | "work_block">,
): string | null {
  if (vehicle.work_ready) return null;
  if (vehicle.status === "suspended") return "Suspended";
  if (vehicle.status === "inactive") return "Not in use";
  return CAR_BLOCK_LABELS[vehicle.work_block ?? "no_approved_car"];
}

export type DriverWorkBlock = components["schemas"]["DriverProfileRead"]["work_blocks"][number];

/** Why an Active driver can't take jobs, in the driver's words (D221). Also Home's step titles. */
export const DRIVER_WORK_BLOCK_WORDS: Record<DriverWorkBlock, string> = {
  fleet_not_active: "Your fleet isn't active right now",
  licence_expired: "Your licence has expired",
  documents_expired: "A document has expired",
  documents_in_review: "Your new documents are being checked",
  documents_rejected: "Your new documents were not accepted",
  bank_details_missing: "We need your bank details",
  documents_not_approved: "Your checks aren't complete yet",
  car_approval_expired: "Your car's approval has expired",
  car_in_review: "Your car is being checked",
  car_rejected: "Your car's documents were not accepted",
  no_approved_car: "You have no approved car",
};

/** Said wherever a driver looks for work while their fleet isn't active. */
export const FLEET_NOT_ACTIVE_NOTE = `${DRIVER_WORK_BLOCK_WORDS.fleet_not_active}, so you can't take jobs or start trips. Ask them about it.`;

/** That note for a driver these reasons keep from work, or null. */
export const fleetNote = (blocks: readonly DriverWorkBlock[]): string | null =>
  blocks.includes("fleet_not_active") ? FLEET_NOT_ACTIVE_NOTE : null;

/** Reasons that wait on Terrax Media's checks or the driver's fleet, not on the driver. */
const WAITING_BLOCKS: readonly DriverWorkBlock[] = [
  "fleet_not_active",
  "documents_in_review",
  "documents_not_approved",
  "car_in_review",
];

export const ADD_BANK_DETAILS = "Add bank details";

/** The link to what the driver must send before they can work again; null when they only wait. */
export function documentsLink(blocks: readonly DriverWorkBlock[]): string | null {
  const due = blocks.filter((block) => !WAITING_BLOCKS.includes(block));
  if (!due.length) return null;
  return due.every((block) => block === "bank_details_missing")
    ? ADD_BANK_DETAILS
    : "See your documents";
}

/** Papers that need something or are being checked: Profile shows them before the rest. */
export const papersFirst = (blocks: readonly DriverWorkBlock[]): boolean =>
  blocks.some((block) => block !== "fleet_not_active");

/** Why an Active driver can't take jobs, or null when they can. The pages that show it link to
 * the documents when the driver must renew something. */
export function workBlockLine(blocks: readonly DriverWorkBlock[]): string | null {
  if (!blocks.length) return null;
  const fleet = fleetNote(blocks);
  if (fleet) return fleet;
  const reasons = blocks
    .map((block) => DRIVER_WORK_BLOCK_WORDS[block])
    .map((words) => words[0]!.toLowerCase() + words.slice(1))
    .join(" and ");
  return `You can't take jobs right now: ${reasons}.`;
}

/** "2021 Toyota Corolla Silver" */
export function vehicleDescription(vehicle: {
  year?: number | null;
  make?: string | null;
  model?: string | null;
  color?: string | null;
}): string {
  return (
    [vehicle.year, vehicle.make, vehicle.model, vehicle.color].filter(Boolean).join(" ") ||
    "Car details not added"
  );
}

/** The "Your details" form: licence number and usual areas, with the country kept as saved. */
export const profileSchema = z.object({
  license_number: z
    .string()
    .trim()
    .max(64)
    .transform((v) => (v === "" ? null : v)),
  usual_areas: usualAreasSchema,
  country_code: z
    .string()
    .trim()
    .toUpperCase()
    .transform((v) => (v === "" ? null : v))
    .pipe(z.string().length(2, "Enter a two-letter country code, e.g. NG for Nigeria.").nullable()),
});

export type DriverContact = components["schemas"]["DriverContactStateRead"];
export type PhoneChallenge = components["schemas"]["DriverPhoneChallengeRead"];

/** A code was asked for, now or on an earlier visit, and Terrax Media may have recorded it since. */
export const canCheckPhone = (contact: DriverContact) =>
  !contact.phone?.verified && contact.challenge?.status === "pending";

/** The contact state once a new code is issued: its challenge replaces the old one. */
export function withIssuedChallenge(
  contact: DriverContact | undefined,
  issued: PhoneChallenge,
): DriverContact | undefined {
  return contact
    ? {
        ...contact,
        challenge: {
          id: issued.id,
          phone_version_id: issued.phone_version_id,
          status: issued.status,
          attempt_count: issued.attempt_count,
          max_attempts: issued.max_attempts,
          expires_at: issued.expires_at,
          verified_at: issued.verified_at,
        },
      }
    : contact;
}

/** A fresh status read makes the shown code stale once it is verified, replaced or closed. */
export function shownCodeIsStale(next: DriverContact, shownId: string | undefined): boolean {
  return Boolean(
    next.phone?.verified || next.challenge?.id !== shownId || next.challenge?.status !== "pending",
  );
}

/** The last code can no longer be used. */
export function previousCodeClosed(contact: DriverContact | undefined): boolean {
  return ["expired", "exhausted"].includes(contact?.challenge?.status ?? "");
}

/** The code's expiry in Nigeria time, as "14:05". */
export function challengeExpiryTime(expiresAt: string): string {
  return new Date(expiresAt).toLocaleTimeString("en-NG", {
    timeZone: "Africa/Lagos",
    hour: "2-digit",
    minute: "2-digit",
  });
}
