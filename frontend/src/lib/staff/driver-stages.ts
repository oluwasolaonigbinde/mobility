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
  suspended: "Suspended",
  not_approved: "Not approved",
  // The server's "other": an approved driver who can't work now, because their login is
  // suspended or disabled, or their documents or car are no longer currently approved
  // (a car's approval ended, documents being renewed). Pages give the reason when they know it.
  other: "Can't take jobs",
};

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
 * `stage` is the server's driver stage; `bankChecked` says Finance has checked the account;
 * `submitted` is false while the driver has not yet sent their details.
 */
export function driverStops(
  stage: string,
  bankChecked: boolean,
  appliedNote?: string,
  submitted = true,
): Stop[] {
  const approved = ["approved", "available", "on_a_job", "other"].includes(stage);
  const done = [
    approved || submitted,
    approved || bankChecked,
    approved,
    stage === "available" || stage === "on_a_job",
    stage === "on_a_job",
  ];
  const current = done.findIndex((value) => !value);
  return DRIVER_STAGES.map((name, index) => ({
    name,
    state: done[index] ? "done" : index === current ? "current" : "later",
    ...(index === 0 && appliedNote ? { note: appliedNote } : {}),
  }));
}
