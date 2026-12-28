import { ApiError } from "@web/lib/api/errors";
import {
  APPLICATION_COPY,
  APPLICATION_ERRORS,
  ONBOARDING_ACCESS_ERRORS,
  parseApplication,
  parseOnboardingAccess,
  refusedPhone,
  typedContactValues,
  type ApplicationFieldErrors,
  type ContactField,
  type TypedContact,
} from "@web/lib/apply/application-rules";
import { validContinuation, type ApplicationContinuation } from "@web/lib/apply/continuation";
import type { District } from "@web/lib/driver/usual-areas";
import type { components } from "@web/lib/api/schema";
import type { ApiClient } from "../api/client";
import { publicErrorMessage } from "../api/public-error";
import { call } from "../profile/document-upload";

/**
 * The applicant's calls, as the website's `app/apply/actions.ts`, its
 * `/api/apply/onboarding/*` routes and the forms that call them make them. Every one is
 * made on the public client, which never carries a driver's bearer: an applicant has
 * no account yet, and a signed-in driver applying again is still an applicant here.
 * The application token travels only in a JSON body, never in a URL, and nothing here
 * logs or stores it.
 */

export type ApplicationCar = { vehicle_id: string; plate_number: string; status: string };
export type BankCheck = {
  outcome: "resolved" | "unavailable";
  account_name?: string | null;
  bank_check_receipt: string;
};
export type PersonPayeeBody = components["schemas"]["PersonPayeeSubmissionCreate"];
export type VehicleBody = components["schemas"]["ApplicantVehicleSubmissionCreate"];

export interface DriverApplicationState {
  error?: string;
  fieldErrors?: ApplicationFieldErrors;
  /** The address the next link goes to, once the application is sent. */
  sentTo?: string;
  values?: TypedContact;
}

export type ContactInput = Record<ContactField, string> & { usual_areas: District[]; country_code: string; fleet_code?: string };

/** The website's `submitDriverApplicationAction`. */
export async function submitApplication(api: ApiClient, input: ContactInput): Promise<DriverApplicationState> {
  const values = () => typedContactValues((name) => input[name], input.usual_areas);
  const parsed = parseApplication({ fleet_code: undefined, ...input });
  if (!parsed.success) return { fieldErrors: parsed.fieldErrors, values: values() };
  try {
    const { data } = await api.POST("/api/v1/auth/register-driver", { body: parsed.data });
    if (!data) return { error: APPLICATION_COPY.sendFailed, values: values() };
    return { sentTo: parsed.data.email };
  } catch (error) {
    const fieldErrors = refusedPhone(error);
    if (fieldErrors) return { fieldErrors, values: values() };
    return {
      values: values(),
      error:
        error instanceof ApiError
          ? publicErrorMessage(error, APPLICATION_ERRORS, APPLICATION_COPY.sendFailed)
          : APPLICATION_COPY.noConnection,
    };
  }
}

export interface DriverOnboardingAccessState {
  error?: string;
  /** What is wrong with the typed address, shown under it. */
  emailError?: string;
  done?: string;
  email?: string;
}

/** The website's `requestDriverOnboardingAccessAction`: never says whether an application exists. */
export async function requestOnboardingAccess(api: ApiClient, email: string): Promise<DriverOnboardingAccessState> {
  const parsed = parseOnboardingAccess(email);
  if (!parsed.success) return { emailError: parsed.error, email };
  try {
    await api.POST("/api/v1/auth/driver-onboarding-access/request", { body: { email: parsed.email } });
  } catch (error) {
    return {
      error: publicErrorMessage(error, ONBOARDING_ACCESS_ERRORS, APPLICATION_COPY.linkFailed),
      email: parsed.email,
    };
  }
  return { done: APPLICATION_COPY.linkSent, email: parsed.email };
}

/**
 * Where the application link leads: the continuation, checked as the website checks it
 * (`validContinuation`), and for the car step the applicant's own cars. Throws for an
 * unavailable, inconsistent or expired link, as the website's journey does.
 */
export async function continueApplication(
  api: ApiClient,
  token: string,
  signal?: AbortSignal,
): Promise<{ continuation: ApplicationContinuation; cars: ApplicationCar[] }> {
  const body = { application_access_token: token };
  const { data } = await api.POST("/api/v1/auth/driver-onboarding/continue", { body, signal });
  const continuation = validContinuation(data);
  if (!continuation) throw new Error("unavailable");
  let cars: ApplicationCar[] = [];
  if (continuation.step === "car") {
    const { data: carData } = await api.POST("/api/v1/auth/driver-onboarding/vehicles", { body, signal });
    const items = (carData as { items?: unknown } | undefined)?.items;
    if (!Array.isArray(items)) throw new Error("unavailable");
    cars = items as ApplicationCar[];
  }
  return { continuation, cars };
}

/** The bank account-name check (`ApplicationBankDetails`). */
export const checkAccountName = (
  api: ApiClient,
  body: { application_access_token: string; bank_code: string; account_number: string },
): Promise<BankCheck> =>
  call(() => api.POST("/api/v1/auth/driver-onboarding/account-name", { body })) as Promise<BankCheck>;

/** "I don't drive for this fleet": before the details are sent, the applicant can say so. */
export const leaveFleet = (api: ApiClient, token: string) =>
  call(() => api.POST("/api/v1/auth/driver-onboarding/leave-fleet", { body: { application_access_token: token } }));

/** The fleet a joining link belongs to, or the website's words for why it can't be used now. */
export async function readJoiningFleet(api: ApiClient, code: string): Promise<{ name: string } | { problem: string }> {
  try {
    const { data } = await api.GET("/api/v1/auth/fleets/{join_code}", { params: { path: { join_code: code } } });
    if (data) return { name: data.name };
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) return { problem: APPLICATION_COPY.joiningLinkDead };
  }
  return { problem: APPLICATION_COPY.joiningLinkUnread };
}

export const sendPersonPayee = (api: ApiClient, body: PersonPayeeBody) =>
  call(() => api.POST("/api/v1/auth/driver-onboarding/person-payee", { body }));

export const sendVehicle = (api: ApiClient, body: VehicleBody) =>
  call(() => api.POST("/api/v1/auth/driver-onboarding/vehicle", { body }));
