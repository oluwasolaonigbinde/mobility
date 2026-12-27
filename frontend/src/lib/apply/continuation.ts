import type { components } from "@/lib/api/schema";

/**
 * Where the applicant is, decided by the server and shared by the website and the driver
 * app: the part to send next, or `review` once everything is in. Both clients ask again
 * with the same link after every part they send.
 */
export type ApplicationContinuation = components["schemas"]["ApplicationContinuationRead"];
type ApplicationStep = ApplicationContinuation["step"];

const STEPS: readonly ApplicationStep[] = ["details", "car", "review"];

export const isApplicationStep = (value: unknown): value is ApplicationStep =>
  STEPS.includes(value as ApplicationStep);

export const APPLICATION_REVIEW_COPY = {
  title: "We’re checking your application",
  body: "We’ll email you when we’ve finished.",
} as const;

/** Words for the Details step, which asks a fleet's driver for no bank details (D235). */
export const detailsCopy = (fleetName: string | null) =>
  fleetName
    ? {
        title: "Your ID",
        intro:
          "Add your ID and two files. We don't need your bank details. Read the agreement below. We keep your details private.",
      }
    : {
        title: "Your ID and bank details",
        intro:
          "Add your ID, bank details and two files. Read the agreement below. We keep your details private.",
      };

/** The application's steps for the row above it: those before this one are done, all of them in review. */
export function applicationSteps(step: "apply" | ApplicationStep, fleetName: string | null) {
  const keys = ["apply", "details", "car"] as const;
  const titles = {
    apply: "Contact details",
    details: fleetName ? "Your ID" : "ID and bank details",
    car: "Your car",
  };
  const reached = step === "review" ? keys.length : keys.indexOf(step);
  return keys.map((key, index) => ({
    key,
    title: titles[key],
    done: index < reached,
    current: index === reached,
  }));
}

/**
 * The continuation answer, or null (shown as an unavailable link) when it is
 * expired or inconsistent. A reason comes only with a part to send again.
 */
export function validContinuation(value: unknown): ApplicationContinuation | null {
  if (!value || typeof value !== "object") return null;
  const {
    step,
    changes_reason: reason,
    expires_at: expiresAt,
    fleet_name: fleetName,
    can_leave_fleet: canLeaveFleet,
  } = value as Record<string, unknown>;
  if (
    !isApplicationStep(step) ||
    typeof expiresAt !== "string" ||
    !(Date.parse(expiresAt) > Date.now())
  )
    return null;
  if (reason != null && (step === "review" || typeof reason !== "string" || !reason.trim()))
    return null;
  if (fleetName != null && (typeof fleetName !== "string" || !fleetName.trim())) return null;
  return {
    step,
    changes_reason: (reason as string | null) ?? null,
    expires_at: expiresAt,
    fleet_name: (fleetName as string | null) ?? null,
    can_leave_fleet: fleetName != null && canLeaveFleet === true,
  };
}
