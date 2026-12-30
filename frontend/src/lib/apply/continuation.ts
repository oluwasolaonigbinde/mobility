import type { components } from "@/lib/api/schema";

/**
 * Where the applicant is, decided by the server and shared by the website and the driver
 * app: the part to send next, or `review` once everything is in. Both clients ask again
 * with the same link after every part they send.
 */
export type ApplicationContinuation = components["schemas"]["ApplicationContinuationRead"];
type ApplicationStep = ApplicationContinuation["step"];
/** The parts of the Details step asked for. */
export type DetailsToSend = components["schemas"]["DetailsToSendRead"];

const STEPS: readonly ApplicationStep[] = ["details", "car", "review"];

export const isApplicationStep = (value: unknown): value is ApplicationStep =>
  STEPS.includes(value as ApplicationStep);

export const APPLICATION_REVIEW_COPY = {
  title: "We’re checking your application",
  body: "We’ll email you when we’ve finished.",
} as const;

const ID_DOCUMENTS = ["driver_license", "driver_photo"] as const;

/** Everything the Details step asks for the first time: a fleet's driver, no bank details (D235). */
const allDetails = (fleetName: string | null): DetailsToSend => ({
  documents: [...ID_DOCUMENTS],
  nin: true,
  bank: !fleetName,
  agreement: true,
});

/** What the Details step asks for and its words: all of it, or only the parts asked for again. */
export function detailsStep(fleetName: string | null, again: DetailsToSend | null) {
  const all = allDetails(fleetName);
  const asked = again ?? all;
  const keepsRest =
    asked.nin !== all.nin ||
    asked.bank !== all.bank ||
    asked.documents.length < all.documents.length;
  return {
    asked,
    title: fleetName ? "Your ID" : "Your ID and bank details",
    intro: keepsRest
      ? "Send only what we ask for here. We keep the rest as you sent it."
      : fleetName
        ? "We don't need your bank details. We keep your details private."
        : "We keep your details private.",
  };
}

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

/** The parts asked for again, null when there are none, or undefined when it can't be read. */
function readDetailsToSend(value: unknown): DetailsToSend | null | undefined {
  if (value == null) return null;
  const { documents, nin, bank, agreement } = value as Record<string, unknown>;
  if (
    !Array.isArray(documents) ||
    !documents.every((kind) => ID_DOCUMENTS.includes(kind)) ||
    ![nin, bank, agreement].every((part) => typeof part === "boolean")
  )
    return undefined;
  return { documents, nin, bank, agreement } as DetailsToSend;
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
    details_to_send: toSend,
  } = value as Record<string, unknown>;
  if (
    !isApplicationStep(step) ||
    typeof expiresAt !== "string" ||
    !(Date.parse(expiresAt) > Date.now())
  )
    return null;
  if (reason != null && (step === "review" || typeof reason !== "string" || !reason.trim()))
    return null;
  const detailsToSend = readDetailsToSend(toSend);
  if (detailsToSend === undefined) return null;
  if (fleetName != null && (typeof fleetName !== "string" || !fleetName.trim())) return null;
  return {
    step,
    changes_reason: (reason as string | null) ?? null,
    details_to_send: detailsToSend,
    expires_at: expiresAt,
    fleet_name: (fleetName as string | null) ?? null,
    can_leave_fleet: fleetName != null && canLeaveFleet === true,
  };
}
