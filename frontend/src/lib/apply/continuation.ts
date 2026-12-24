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

/**
 * The continuation answer, or null (shown as an unavailable link) when it is
 * expired or inconsistent. A reason comes only with a part to send again.
 */
export function validContinuation(value: unknown): ApplicationContinuation | null {
  if (!value || typeof value !== "object") return null;
  const { step, changes_reason: reason, expires_at: expiresAt } = value as Record<string, unknown>;
  if (
    !isApplicationStep(step) ||
    typeof expiresAt !== "string" ||
    !(Date.parse(expiresAt) > Date.now())
  )
    return null;
  if (reason != null && (step === "review" || typeof reason !== "string" || !reason.trim()))
    return null;
  return { step, changes_reason: (reason as string | null) ?? null, expires_at: expiresAt };
}
