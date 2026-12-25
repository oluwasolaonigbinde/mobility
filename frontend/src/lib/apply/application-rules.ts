import { z } from "zod";
import { districtOf, usualAreasSchema, type District } from "@/lib/driver/usual-areas";

/**
 * The driver application's rules and wording, shared by the website's server actions
 * (`app/apply/actions.ts`) and the Android driver app (REQ-343 stage 5, D177): the
 * contact form's checks, the "email me a link" check, and every message either can
 * show.
 */

const optionalText = (max: number) =>
  z.preprocess((value) => {
    const text = String(value ?? "").trim();
    return text || undefined;
  }, z.string().max(max).optional());

export const applicationSchema = z.object({
  email: z.string().trim().toLowerCase().email("Enter a valid email address"),
  full_name: z.string().trim().min(1, "Enter your full name").max(255),
  phone: optionalText(32),
  usual_areas: usualAreasSchema,
  country_code: optionalText(2).transform((value) => value?.toUpperCase()),
  /** From a fleet's joining link; a link with no code is an application without a fleet. */
  fleet_code: optionalText(64),
});

export const onboardingAccessSchema = z.object({
  email: z.string().trim().toLowerCase().email("Enter a valid email address"),
});

export const APPLICATION_COPY = {
  emailInvalid: "Enter a valid email address",
  sendFailed: "We couldn't send your application right now. Please try again later.",
  noConnection: "We couldn't connect. Check your internet connection and try again.",
  linkSent: "If your application is still open, we've emailed you a link to continue.",
  joiningLinkDead: "This joining link doesn't work. Check it with the fleet.",
  joiningLinkUnread: "We couldn't open this joining link. Try again in a few minutes.",
  linkFailed: "We couldn't send a new link right now. Try again in a few minutes.",
} as const;

/** What is wrong with a typed NIN, or nothing: said before anything is uploaded. */
export const ninProblem = (nin: string): string | undefined =>
  /^\d{11}$/.test(nin) ? undefined : "Your NIN has 11 digits. Type it again.";

/** The steps' own words under their names. */
export const CAR_STEP_DETAIL = "Your car (2010 or newer) and its papers";

/** Approved words for a refused application, by error code. */
export const APPLICATION_ERRORS: Readonly<Record<string, string>> = {
  EMAIL_NOT_CONFIGURED:
    "Driver applications aren't available right now. Please contact Terrax Media.",
  FLEET_LINK_INVALID:
    "This joining link doesn't work. Check it with the fleet, or apply without a fleet.",
};

/** Approved words for a refused "email me a link", by error code. */
export const ONBOARDING_ACCESS_ERRORS: Readonly<Record<string, string>> = {
  EMAIL_NOT_CONFIGURED:
    "Application links aren't available right now. Please contact Terrax Media.",
};

/** A fleet's joining link: whose it is and what it means for pay. */
export const joiningFleetText = (fleetName: string): string =>
  `You're applying to drive for ${fleetName}. They're paid for your jobs, so ask them for your share. We won't ask for your bank details.`;

/** Asked before an applicant leaves the fleet whose link they used. */
export const leaveFleetQuestion = (fleetName: string) => ({
  title: `You don't drive for ${fleetName}?`,
  description: `You'll apply on your own. You'll be paid yourself, so we'll ask for your bank details. If you want to drive for ${fleetName} later, contact Terrax Media.`,
  cancelLabel: "Go back",
  confirmLabel: "Apply on my own",
});

/** Who the pay for a driver's jobs goes to, in the same words on every screen (D235). */
export const paidToText = (fleetName: string | null | undefined): string =>
  fleetName ? `Paid to ${fleetName}. Ask them for your share.` : "Paid to you.";

export type ApplicationFieldErrors = Partial<
  Record<"email" | "full_name" | "phone" | "usual_areas" | "country_code", string>
>;

export const CONTACT_FIELDS = ["full_name", "email", "phone"] as const;
export type ContactField = (typeof CONTACT_FIELDS)[number];
export type TypedContact = Partial<Record<ContactField, string>> & { usual_areas?: District[] };

/** The typed contact details and ticked areas, kept after a failed send so the form doesn't clear. */
export function typedContactValues(
  get: (name: ContactField) => unknown,
  areas: readonly unknown[],
): TypedContact {
  return {
    ...Object.fromEntries(
      CONTACT_FIELDS.map((name) => {
        const value = get(name);
        return [name, typeof value === "string" ? value.slice(0, 255) : ""];
      }),
    ),
    usual_areas: areas.flatMap((area) => districtOf(area) ?? []),
  };
}

/** The application's checked body, or the first message for each field that failed. */
export function parseApplication(
  input: Record<
    "email" | "full_name" | "phone" | "usual_areas" | "country_code" | "fleet_code",
    unknown
  >,
):
  | { success: true; data: z.infer<typeof applicationSchema> }
  | { success: false; fieldErrors: ApplicationFieldErrors } {
  const parsed = applicationSchema.safeParse(input);
  if (parsed.success) return { success: true, data: parsed.data };
  const fields = parsed.error.flatten().fieldErrors;
  return {
    success: false,
    fieldErrors: {
      email: fields.email?.[0],
      full_name: fields.full_name?.[0],
      phone: fields.phone?.[0],
      usual_areas: fields.usual_areas?.[0],
      country_code: fields.country_code?.[0],
    },
  };
}

/** The checked email for "email me a link", or its message. */
export function parseOnboardingAccess(
  email: unknown,
): { success: true; email: string } | { success: false; error: string } {
  const parsed = onboardingAccessSchema.safeParse({ email });
  if (parsed.success) return { success: true, email: parsed.data.email };
  return {
    success: false,
    error: parsed.error.flatten().fieldErrors.email?.[0] ?? APPLICATION_COPY.emailInvalid,
  };
}
