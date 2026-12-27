import type { ChipTone } from "@/components/staff/chips";
import type { components } from "@/lib/api/schema";

type Car = components["schemas"]["AdminVehicleRead"];

const CAR_STATES: Record<string, { label: string; tone?: ChipTone }> = {
  active: { label: "Active", tone: "quiet" },
  pending: { label: "In review", tone: "gold" },
  suspended: { label: "Suspended", tone: "red" },
  inactive: { label: "Retired" },
};

/**
 * The one chip of a car, the same on Cars and on its driver's record. An ended approval is
 * said whether or not the expiry check has moved the car back to pending yet, until new
 * documents are with Compliance. `inReview` is whether they are; undefined when that could
 * not be read.
 */
export function carLook(
  car: Pick<Car, "status" | "approval_valid_until" | "work_block">,
  inReview: boolean | undefined,
  now: Date,
): { label: string; tone?: ChipTone } {
  const pending = car.status === "pending";
  const ended =
    (pending || car.status === "active") &&
    (car.work_block === "car_approval_expired" ||
      (Boolean(car.approval_valid_until) &&
        Date.parse(car.approval_valid_until!) <= now.getTime()));
  if (ended && !(pending && inReview)) return { label: "Approval expired", tone: "red" };
  if (pending && inReview === false) return { label: "Waiting for documents" };
  return CAR_STATES[car.status] ?? { label: "Unknown" };
}

/** "Toyota Corolla 2019, black": what is known of a car besides its plate. */
export function carWords(
  car: Partial<Pick<Car, "make" | "model" | "year" | "color">>,
): string | undefined {
  const name = [car.make, car.model, car.year].filter(Boolean).join(" ");
  return name && car.color ? `${name}, ${car.color.toLowerCase()}` : name || car.color || undefined;
}
