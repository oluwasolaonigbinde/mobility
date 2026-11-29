import { unstable_rethrow } from "next/navigation";
import { publicActionMessage } from "./public-action-message";

export function publicActionError(
  error: unknown,
  messages?: Readonly<Record<string, string>>,
  fallback?: string,
): string {
  unstable_rethrow(error);
  return publicActionMessage(error, messages, fallback);
}
