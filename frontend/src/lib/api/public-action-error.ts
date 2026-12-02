import { unstable_rethrow } from "next/navigation";
import { departmentPhrase, isDepartment } from "@/lib/staff/workspaces";
import { ApiError } from "./errors";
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
