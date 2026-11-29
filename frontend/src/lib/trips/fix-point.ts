import type { QueuedPing } from "./ping-queue";

/**
 * A location fix turned into a trip point, and the miles between two fixes. Pure, so
 * the website's tracker and the driver app record a fix the same way.
 */

/** The fields read from one fix; a browser `GeolocationPosition` fits as it is. */
export interface PositionFix {
  /** Fix time in milliseconds since the epoch. */
  timestamp: number;
  coords: {
    latitude: number;
    longitude: number;
    accuracy?: number | null;
    speed?: number | null;
    heading?: number | null;
  };
}

export type FixPoint = Omit<QueuedPing, "sequence_number">;

/**
 * The fix's own time in exact milliseconds, floats kept as floats, missing values
 * null, and a heading kept only when it is a real angle from 0 up to (not including)
 * 360.
 */
export function fixToPoint(position: PositionFix): FixPoint {
  return {
    recorded_at: new Date(position.timestamp).toISOString(),
    lat: position.coords.latitude,
    lon: position.coords.longitude,
    accuracy_m: position.coords.accuracy ?? null,
    speed_mps: position.coords.speed ?? null,
    heading_degrees:
      position.coords.heading !== null &&
      position.coords.heading !== undefined &&
      Number.isFinite(position.coords.heading) &&
      position.coords.heading >= 0 &&
      position.coords.heading < 360
        ? position.coords.heading
        : null,
  };
}

/** Great-circle miles between two positions (the "miles recorded" a driver sees). */
export function milesBetween(
  from: { latitude: number; longitude: number },
  to: { latitude: number; longitude: number },
): number {
  const radians = Math.PI / 180;
  const dLat = (to.latitude - from.latitude) * radians;
  const dLon = (to.longitude - from.longitude) * radians;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(from.latitude * radians) * Math.cos(to.latitude * radians) * Math.sin(dLon / 2) ** 2;
  return (6371000 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a))) / 1609.344;
}
