/**
 * The car year rule and its words (D226), shared by the website's application form, the
 * staff car form and the Android driver app.
 */

export const MIN_CAR_YEAR = 2010;

export const CAR_YEAR_MESSAGE = `Cardvert accepts cars from ${MIN_CAR_YEAR} or newer.`;

/** The typed year as the server takes it (up to next year), or null when it is refused. */
export function acceptedCarYear(typed: string): number | null {
  const year = /^\d{4}$/.test(typed.trim()) ? Number(typed) : 0;
  return year >= MIN_CAR_YEAR && year <= new Date().getFullYear() + 1 ? year : null;
}
