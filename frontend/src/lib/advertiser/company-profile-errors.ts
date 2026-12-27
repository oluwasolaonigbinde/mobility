import { ApiError } from "@/lib/api/errors";

/** Why the company details weren't saved, in plain words; the API's own text is never shown. */
export function companyUpdateError(error: unknown): string {
  if (!(error instanceof ApiError))
    return "We couldn't confirm your changes. Refresh to check them.";
  if (error.code === "INVALID_COMPANY_PROFILE") return "Check the email addresses.";
  return error.code === "TRY_AGAIN_SOON"
    ? "This page is busy. Try again in a moment."
    : "Your changes weren't saved. Try again.";
}
