import { z } from "zod";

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
  service_city: z
    .string({ error: "Enter the city you drive in" })
    .trim()
    .min(1, "Enter the city you drive in")
    .max(128, "Use 128 characters or fewer for your city"),
  country_code: optionalText(2).transform((value) => value?.toUpperCase()),
});

export const onboardingAccessSchema = z.object({
  email: z.string().trim().toLowerCase().email("Enter a valid email address"),
});

export const APPLICATION_COPY = {
  emailInvalid: "Enter a valid email address",
  sendFailed: "We couldn't send your application right now. Please try again later.",
  noConnection: "We couldn't connect. Check your internet connection and try again.",
  linkSent: "If your application is still open, we've emailed you a link to continue.",
  linkFailed: "We couldn't send a new link right now. Try again in a few minutes.",
} as const;

/** Approved words for a refused application, by error code. */
export const APPLICATION_ERRORS: Readonly<Record<string, string>> = {
  EMAIL_NOT_CONFIGURED:
    "Driver applications aren't available right now. Please contact Terrax Media.",
};

/** Approved words for a refused "email me a link", by error code. */
export const ONBOARDING_ACCESS_ERRORS: Readonly<Record<string, string>> = {
  EMAIL_NOT_CONFIGURED:
    "Application links aren't available right now. Please contact Terrax Media.",
};

export type ApplicationFieldErrors = Partial<
  Record<"email" | "full_name" | "phone" | "service_city" | "country_code", string>
>;

export const CONTACT_FIELDS = ["full_name", "email", "phone", "service_city"] as const;
export type ContactField = (typeof CONTACT_FIELDS)[number];

/** The typed contact details, kept after a failed send so the form doesn't clear. */
export function typedContactValues(
  get: (name: ContactField) => unknown,
): Partial<Record<ContactField, string>> {
  return Object.fromEntries(
    CONTACT_FIELDS.map((name) => {
      const value = get(name);
      return [name, typeof value === "string" ? value.slice(0, 255) : ""];
    }),
  );
}

/** The application's checked body, or the first message for each field that failed. */
export function parseApplication(
  input: Record<"email" | "full_name" | "phone" | "service_city" | "country_code", unknown>,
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
      service_city: fields.service_city?.[0],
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
