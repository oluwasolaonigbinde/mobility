/** Address-bar values for staff lists: each is checked before a read uses it. */

/** A whole number of rows to skip; anything else is 0. */
export function offsetOf(value: string | undefined): number {
  return Math.max(0, Math.floor(Number(value) || 0));
}

/** A search term as typed, trimmed and cut to the API's limit. */
export function searchOf(value: string | undefined): string | undefined {
  return value?.trim().slice(0, 120) || undefined;
}

/** What a search that found nothing says, on every staff list. */
export const noMatch = (q: string) => `No match for "${q}".`;

/** `path` with only the values given (empty, undefined and 0 are left out). */
export function hrefWith(
  path: string,
  values: Record<string, string | number | undefined>,
): string {
  const query = new URLSearchParams();
  for (const [name, value] of Object.entries(values))
    if (value !== undefined && value !== "" && value !== 0) query.set(name, String(value));
  return query.size ? `${path}?${query}` : path;
}

/** One of `allowed`, or undefined for anything else in the address bar. */
export function oneOf<T extends string>(allowed: readonly T[], value: string | undefined) {
  return allowed.find((item) => item === value);
}
