import { z } from "zod";
import { ApiError } from "@/lib/api/errors";

/**
 * The complaint forms' validation, request bodies and wording, shared by the
 * website's server actions (`actions.ts`) and the driver app. No framework
 * imports, so the website and the driver app share it.
 */

export interface ComplaintActionState {
  error?: string;
  done?: string;
}

export const COMPLAINT_MESSAGE_MAX_LENGTH = 2000;

const CATEGORIES = [
  "pay_or_payout",
  "trip_or_tracking",
  "campaign_or_job",
  "billing_or_invoice",
  "account",
  "other",
] as const;

const message = z
  .string()
  .trim()
  .min(1, "Write a message first")
  .max(COMPLAINT_MESSAGE_MAX_LENGTH, "Keep your message under 2,000 characters");

export const raiseSchema = z.object({
  category: z.enum(CATEGORIES, { message: "Choose what you need help with" }),
  message,
  reference: z
    .string()
    .regex(/^((campaign|trip|payout):[0-9a-f-]{36})?$/i, "Choose a record from the list"),
  client_request_id: z.string().uuid(),
});

export const followUpSchema = z.object({
  complaint_id: z.string().uuid(),
  message,
  client_request_id: z.string().uuid(),
});

export const CHECK_THE_FORM = "Check the form";
export const RAISE_NOT_FOUND =
  "We couldn't find that record in your account. Choose another one or leave it out.";
export const FOLLOW_UP_NOT_FOUND = "This conversation couldn't be found.";
export const FOLLOW_UP_SENT = "Sent. Customer Service will reply here.";

/** The create body: the chosen `type:id` record split into its two fields, or none. */
export function raiseComplaintBody(parsed: z.infer<typeof raiseSchema>) {
  const { reference, ...rest } = parsed;
  const [referenceType, referenceId] = reference ? reference.split(":") : [];
  return {
    ...rest,
    ...(referenceType
      ? {
          reference_type: referenceType as "campaign" | "trip" | "payout",
          reference_id: referenceId,
        }
      : {}),
  };
}

/** A failed send in plain words; backend text never reaches the person. */
export function explainComplaintError(error: unknown, notFound: string): ComplaintActionState {
  if (!(error instanceof ApiError)) {
    return { error: "Cardvert couldn't send this right now. Check your connection and try again." };
  }
  if (error.status === 401 || error.status === 403) {
    return { error: "You've been signed out. Sign in again, then try again." };
  }
  if (
    error.code === "ADVERTISER_ORGANIZATION_NOT_FOUND" ||
    error.code === "DRIVER_PROFILE_NOT_FOUND"
  ) {
    return { error: "Your account can't use Help right now. Sign in again, then try again." };
  }
  if (error.status === 404) return { error: notFound };
  if (error.code === "COMPLAINT_MESSAGE_LIMIT") {
    return { error: "This conversation is full. Please send a new message instead." };
  }
  if (error.status === 409) {
    return { error: "This was already sent with different details. Refresh the page to see it." };
  }
  if (error.status === 422) {
    return { error: "Some details weren't accepted. Check them and try again." };
  }
  return { error: "Cardvert couldn't send this right now. Try again in a moment." };
}
