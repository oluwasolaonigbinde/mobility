import { unstable_rethrow } from "next/navigation";
import { departmentPhrase, isDepartment } from "@/lib/staff/workspaces";
import { ApiError } from "./errors";
import { UNCONFIRMED } from "./form-problem";
import { publicActionMessage } from "./public-action-message";

export function publicActionError(
  error: unknown,
  messages?: Readonly<Record<string, string>>,
  fallback?: string,
): string {
  unstable_rethrow(error);
  // A staff action outside the caller's departments names who owns it, nothing more.
  if (error instanceof ApiError && error.code === "FORBIDDEN_DEPARTMENT") {
    const named = Array.isArray(error.details?.departments)
      ? error.details.departments.filter(isDepartment)
      : [];
    if (named.length) {
      console.warn("Cardvert action failed", { status: error.status });
      return `This belongs to ${departmentPhrase(named)}.`;
    }
  }
  return publicActionMessage(error, messages, fallback);
}

/**
 * The refusal of a staff action that writes something. When the server never answered, or
 * broke while answering, it may have saved the change, so `unconfirmed` says to check first.
 */
export function sendRefusal(
  error: unknown,
  messages?: Readonly<Record<string, string>>,
  unconfirmed: string = UNCONFIRMED,
): string {
  const refused = error instanceof ApiError && error.status < 500;
  return publicActionError(error, messages, refused ? undefined : unconfirmed);
}
