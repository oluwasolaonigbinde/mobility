import {
  fixToPoint,
  milesBetween as webMilesBetween,
  type FixPoint,
  type PositionFix,
} from "@web/lib/trips/fix-point";

/**
 * Fix → point. The mapping itself is the website's own (`fixToPoint`, shared with
 * trip-tracker.tsx): the fix's time in exact milliseconds, floats kept as floats,
 * missing values null, and a heading kept only when it is a real angle from 0 up to
 * (not including) 360.
 *
 * The browser guarantees a few things before the web tracker ever sees a fix; the
 * phone's location service does not, so the app adds only these checks:
 *   - the time and the position are real and in range, or the fix is dropped;
 *   - speed is null or a real, non-negative number;
 *   - accuracy is null or a real number above zero (see `knownAccuracy`);
 *   - a cached fix is at most 5 seconds old when recording starts (`maximumAge`).
 * For every fix a browser can deliver, the result is identical to the website's.
 */

/** The fields the app reads from one location fix. */
export type LocationFix = PositionFix;

export type TripPoint = FixPoint;

/** The web watch's `maximumAge`: how old a cached fix may be when recording starts. */
export const MAX_CACHED_FIX_AGE_MS = 5_000;

function realNonNegative(value: number | null | undefined): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

/**
 * Android reports "no accuracy estimate" as exactly 0 (`Location.getAccuracy()`, which
 * expo-location passes on unchanged), and no real fix is accurate to 0 metres. Sent
 * as 0 it would count as a perfect fix and that driving would be paid; sent as null
 * the server treats the fix as it treats a poor one (payout_eligibility
 * `_accuracy_fails`), so unknown accuracy can never earn more than known accuracy.
 * Speed 0 and heading 0 are real values (standing still, facing north) and are kept.
 */
function knownAccuracy(value: number | null | undefined): number | null {
  const accuracy = realNonNegative(value);
  return accuracy === 0 ? null : accuracy;
}

/** Null when the fix cannot be a point at all (no usable time or position). */
export function mapFixToPoint(fix: LocationFix): TripPoint | null {
  const { coords, timestamp } = fix;
  if (typeof timestamp !== "number" || !Number.isFinite(timestamp)) return null;
  if (Number.isNaN(new Date(timestamp).getTime())) return null;
  const { latitude, longitude } = coords;
  if (
    typeof latitude !== "number" ||
    typeof longitude !== "number" ||
    !Number.isFinite(latitude) ||
    !Number.isFinite(longitude) ||
    latitude < -90 ||
    latitude > 90 ||
    longitude < -180 ||
    longitude > 180
  )
    return null;
  return {
    ...fixToPoint(fix),
    accuracy_m: knownAccuracy(coords.accuracy),
    speed_mps: realNonNegative(coords.speed),
  };
}

/** True for a fix cached from before recording was switched on. */
export function isStaleFix(fix: LocationFix, captureSinceMs: number | null): boolean {
  return captureSinceMs !== null && fix.timestamp < captureSinceMs - MAX_CACHED_FIX_AGE_MS;
}

/** Great-circle miles between two points, by the web tracker's own formula. */
export function milesBetween(
  from: { lat: number; lon: number },
  to: { lat: number; lon: number },
): number {
  return webMilesBetween(
    { latitude: from.lat, longitude: from.lon },
    { latitude: to.lat, longitude: to.lon },
  );
}
