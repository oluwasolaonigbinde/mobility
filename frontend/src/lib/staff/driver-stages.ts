import type { ChipTone } from "@/components/staff/chips";
import type { Stop } from "@/components/staff/route-line";
import type { components } from "@/lib/api/schema";
import { shortDay } from "./format";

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

/** An applicant who hasn't sent everything, the same on Drivers, the record and Compliance. */
export const WAITING_FOR_DOCUMENTS = "Waiting for the driver's documents";

/** The "Don't approve" pop-up, on the record and in Compliance: it is final, and silent. */
export const NOT_APPROVED_WORDS = "This closes the application for good. The driver isn't told.";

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

/** A driver's work blocks in words, one line each. */
export const workBlockLines = (blocks: readonly WorkBlock[] | undefined): string[] =>
  (blocks ?? []).map((block) => WORK_BLOCK_WORDS[block]);

type Driver = Pick<
  components["schemas"]["AdminDriverProfileRead"],
  "stage" | "onboarding_status" | "login_status" | "work_blocks"
>;

/**
 * The stage the chip shows. A driver suspended or refused while their application is still
 * open keeps the server stage "Applied": the stronger state is the chip, the stage a note.
 */
export function shownStage(driver: Driver): Stage {
  if (driver.onboarding_status === "suspended") return "suspended";
  if (driver.onboarding_status === "rejected") return "not_approved";
  return driver.stage;
}

/** What the stage chip alone doesn't say about a stopped driver, one line each. */
export function stageLines(driver: Driver): string[] {
  if (driver.stage === "applied" && shownStage(driver) !== "applied")
    return ["Application still open"];
  // "other": their login is off, or their fleet isn't active.
  if (driver.stage === "other" && ["suspended", "disabled"].includes(driver.login_status))
    return ["Login turned off"];
  return ["needs_renewal", "other"].includes(driver.stage)
    ? workBlockLines(driver.work_blocks)
    : [];
}

/** What an applicant's application waits for; `complete` while everything else was read. */
export interface ApplicationWaits {
  person: boolean;
  bank: boolean;
  car: boolean;
  complete: boolean;
}

/** What an applicant waits for, or since when they have applied while that is unknown. */
export function appliedNote(
  driver: Pick<components["schemas"]["AdminDriverProfileRead"], "created_at">,
  waiting: ApplicationWaits | undefined,
): string | undefined {
  if (waiting?.person) return "Ready for review";
  if (waiting?.bank) return "Waiting for Finance's bank check";
  if (waiting?.car) return "Car ready for review";
  if (waiting?.complete) return WAITING_FOR_DOCUMENTS;
  const day = shortDay(driver.created_at);
  return day && `Since ${day}`;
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
 * A driver's step bar: each stage done, current or later. The pin stands on the next stage,
 * marked "Not yet"; the stage reached is the chip beside the name.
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
  const approved = ["approved", "available", "on_a_job"].includes(stage);
  const done = [
    approved || submitted,
    approved || bankChecked !== false,
    approved,
    stage === "available" || stage === "on_a_job",
    stage === "on_a_job",
  ];
  const current = done.findIndex((value) => !value);
  return DRIVER_STAGES.map((name, index): Stop => {
    const note = index === 0 ? appliedNote : index === current ? "Not yet" : undefined;
    return {
      name,
      state: done[index] ? "done" : index === current ? "current" : "later",
      ...(note ? { note } : {}),
    };
  }).filter((stop) => bankChecked !== null || stop.name !== "Bank check");
}
