import { ApiError } from "@web/lib/api/errors";
import type { Bank, DriverDocuments, RenewalTarget } from "@web/lib/driver/document-renewals";
import { readDriverApi } from "@web/lib/driver/driver-read";
import { profileSchema, type DriverContact, type PhoneChallenge } from "@web/lib/driver/profile-views";
import { DRIVER_ACTION_MESSAGES, SERVER_UNREACHABLE_MESSAGE } from "@web/lib/trips/trip-protocol";
import type { District } from "@web/lib/driver/usual-areas";
import type { ApiClient } from "../api/client";
import { publicErrorMessage } from "../api/public-error";
import { call } from "./document-upload";

/**
 * The website Profile page's reads and its forms' calls (REQ-343 stage 4), with the
 * website's rules and wording: `page.tsx`, `profile-form.tsx` (`updateProfileAction`),
 * `document-renewals.tsx`, the bank picker and `phone-verification.tsx`. The website
 * reaches the same API calls through its own routes; the app calls them with the
 * driver's bearer.
 */

/**
 * The profile (a 404 means no driver profile yet) and the first 20 cars with their
 * total. Either failing hides the profile, as on the website.
 */
export async function loadProfile(api: ApiClient) {
  const [profile, vehicles] = await Promise.all([
    readDriverApi(() => api.GET("/api/v1/driver/profile"), { notFoundIsMissing: true }),
    readDriverApi(() => api.GET("/api/v1/driver/vehicles", { params: { query: { limit: 20 } } })),
  ]);
  if ((profile.state !== "ready" && profile.state !== "missing") || vehicles.state !== "ready")
    throw new Error("Profile unavailable");
  return { profile: profile.state === "ready" ? profile.data : null, cars: vehicles.data };
}

export type LoadedProfile = Awaited<ReturnType<typeof loadProfile>>;

/** `updateProfileAction`: the same checks and messages; resolves to an error or nothing. */
export async function saveProfile(
  api: ApiClient,
  input: { license_number: string; usual_areas: District[]; country_code: string },
): Promise<string | undefined> {
  const parsed = profileSchema.safeParse(input);
  if (!parsed.success)
    return parsed.error.issues[0]?.message ?? "Something went wrong. Refresh and try again.";
  try {
    await api.PATCH("/api/v1/driver/profile", { body: parsed.data });
  } catch (error) {
    if (error instanceof ApiError) return publicErrorMessage(error, DRIVER_ACTION_MESSAGES);
    return SERVER_UNREACHABLE_MESSAGE;
  }
  return undefined;
}

export const readDocuments = (api: ApiClient): Promise<DriverDocuments> =>
  call(() => api.GET("/api/v1/driver/documents"));

/** Sends a renewal: the person-payee renewal, or one car's evidence submission. */
export async function sendRenewal(
  api: ApiClient,
  target: RenewalTarget,
  body: Record<string, string | boolean>,
): Promise<void> {
  // The body is built by the website's own `renewalDetails` plus the file ids, exactly
  // as the website sends it; the generated types can't express that shape.
  if (target.vehicleId)
    await call(() =>
      api.POST("/api/v1/driver/vehicles/{vehicle_id}/evidence-submissions", {
        params: { path: { vehicle_id: target.vehicleId! } },
        body: body as never,
      }),
    );
  else await call(() => api.POST("/api/v1/driver/documents/person-payee", { body: body as never }));
}

export async function readBanks(api: ApiClient): Promise<Bank[]> {
  const { data } = await api.GET("/api/v1/auth/driver-onboarding/banks");
  if (!data) throw new Error("Bank list unavailable");
  return data as Bank[];
}

export const readContact = (api: ApiClient): Promise<DriverContact> =>
  call(() => api.GET("/api/v1/driver/contact"));

export async function savePhone(api: ApiClient, phone: string): Promise<void> {
  await call(() => api.PUT("/api/v1/driver/contact/phone", { body: { phone } }));
}

export const requestPhoneCode = (api: ApiClient): Promise<PhoneChallenge> =>
  call(() => api.POST("/api/v1/driver/contact/phone-verification"));
