import type { ChipTone } from "@/components/staff/chips";
import type { Stop } from "@/components/staff/route-line";
import type { components } from "@/lib/api/schema";

type Stage = components["schemas"]["AdminDriverProfileRead"]["stage"];

/** A driver's stage in one word or two, the same on the driver page and beside a conversation. */
export const DRIVER_STAGE_WORDS: Record<Stage, string> = {
  applied: "Applied",
  approved: "Approved",
  available: "Available",
  on_a_job: "On a job",
  // An approved (Active) driver whose documents or car are not currently approved (D221).
  needs_renewal: "Needs renewal",
  suspended: "Suspended",
  not_approved: "Not approved",
  // The server's "other": an approved driver whose fleet isn't active, or whose login is off.
  other: "Can't take jobs",
};

type WorkBlock = components["schemas"]["DriverProfileRead"]["work_blocks"][number];

/** Why a driver's approvals are not current, in staff words (D221). */
export const WORK_BLOCK_WORDS: Record<WorkBlock, string> = {
  fleet_not_active: "Fleet not active",
  licence_expired: "Licence expired",
  documents_expired: "Document expired",
  documents_in_review: "New documents waiting for review",
  documents_rejected: "New documents not accepted",
  bank_details_missing: "Bank details missing",
  documents_not_approved: "Checks incomplete",
  car_approval_expired: "Car approval expired",
  car_in_review: "Car waiting for review",
  car_rejected: "Car documents not accepted",
  no_approved_car: "No approved car",
};

/** A driver's work blocks as one note, or null when there are none. */
export function workBlockNote(blocks: readonly WorkBlock[] | undefined): string | null {
  return blocks?.length ? blocks.map((block) => WORK_BLOCK_WORDS[block]).join(" · ") : null;
}

/** The tone of a driver's stage chip, the same on the drivers list and the driver page. */
export const DRIVER_STAGE_TONES: Partial<Record<Stage, ChipTone>> = {
  applied: "gold",
  available: "green",
  on_a_job: "green",
  suspended: "red",
  not_approved: "red",
};

/** The driver stages the client approved, shown the same on every page. */
export const DRIVER_STAGES = [
  "Applied",
  "Bank check",
  "Approved",
  "Available",
  "On a job",
] as const;

/**
 * A driver's step bar: each stage done, current or later.
 * `stage` is the server's driver stage; `bankChecked` says Finance has checked the account,
 * and is null for a driver who sent none because their fleet is paid: no such step then;
 * `submitted` is false while the driver has not yet sent everything we ask for.
 */
export function driverStops(
  stage: string,
  bankChecked: boolean | null,
  appliedNote?: string,
  submitted = true,
): Stop[] {
  const approved = ["approved", "available", "on_a_job", "needs_renewal", "other"].includes(stage);
  const done = [
    approved || submitted,
    approved || bankChecked !== false,
    approved,
    stage === "available" || stage === "on_a_job",
    stage === "on_a_job",
  ];
  const current = done.findIndex((value) => !value);
  return DRIVER_STAGES.map((name, index): Stop => ({
    name,
    state: done[index] ? "done" : index === current ? "current" : "later",
    ...(index === 0 && appliedNote ? { note: appliedNote } : {}),
  })).filter((stop) => bankChecked !== null || stop.name !== "Bank check");
}
