import type { z } from "zod";

/** A hidden field that no longer matches: the page is out of date. */
export const STALE = "This changed since you opened it. Reload the page.";

/**
 * The schema's own words for a field the person typed; anything else (a hidden id, a
 * fixed choice, a value the page set) means a stale page. Every check on a typed field
 * carries its own plain message, so no validator text reaches a person.
 */
export function formProblem(error: z.ZodError, typed: readonly string[]): string {
  const issue = error.issues[0];
  const field = issue?.path[0];
  return issue && typeof field === "string" && typed.includes(field) ? issue.message : STALE;
}
