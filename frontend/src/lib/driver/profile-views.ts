import { z } from "zod";
import type { components } from "@/lib/api/schema";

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

export const VEHICLE_LABELS: Record<string, string> = {
  active: "Approved",
  pending: "Being reviewed",
  inactive: "Not in use",
  suspended: "Suspended",
};

export function accountTone(status: string): "green" | "amber" | "coral" {
  return status === "active" ? "green" : status === "pending" ? "amber" : "coral";
}

/** "2021 Toyota Corolla Silver", or the car's type when nothing else is known. */
export function vehicleDescription(vehicle: {
  year?: number | null;
  make?: string | null;
  model?: string | null;
  color?: string | null;
  vehicle_type: string;
}): string {
  return (
    [vehicle.year, vehicle.make, vehicle.model, vehicle.color].filter(Boolean).join(" ") ||
    vehicle.vehicle_type
  );
}

/** The "Your details" form: licence number and city, with the country kept as saved. */
export const profileSchema = z.object({
  license_number: z
    .string()
    .trim()
    .max(64)
    .transform((v) => (v === "" ? null : v)),
  service_city: z.string().trim().min(1, "Enter the city you drive in").max(128),
  country_code: z
    .string()
    .trim()
    .toUpperCase()
    .transform((v) => (v === "" ? null : v))
    .pipe(z.string().length(2, "Enter a two-letter country code, e.g. NG for Nigeria.").nullable()),
});

export type DriverContact = components["schemas"]["DriverContactStateRead"];
export type PhoneChallenge = components["schemas"]["DriverPhoneChallengeRead"];

/** The line under "Phone number". */
export function phoneStatusLine(contact: DriverContact): string {
  if (contact.phone?.verified) return "Your phone is verified.";
  if (contact.phone) return `${contact.phone.masked_phone} · Not verified yet`;
  if (contact.challenge) return "Not verified yet.";
  return "Save your number before verifying it.";
}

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
