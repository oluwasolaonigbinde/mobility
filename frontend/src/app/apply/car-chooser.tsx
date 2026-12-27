"use client";
import type { ApplicationCar } from "./application-journey";

/** The cars sent before, by plate; the only one is chosen already. */
export function CarChooser({ cars, error }: { cars: ApplicationCar[]; error?: string }) {
  if (!cars.length) return null;
  const choices = [
    ...cars.map((car) => ({ id: car.vehicle_id, label: car.plate_number })),
    { id: "", label: "A different car" },
  ];
  return (
    <fieldset>
      <legend className="text-ink text-sm font-medium">Which car are you updating?</legend>
      {choices.map(({ id, label }) => (
        <label key={id} className="flex min-h-11 items-center gap-2.5 text-sm">
          <input
            type="radio"
            name="vehicle_id"
            value={id}
            defaultChecked={Boolean(id) && cars.length === 1}
            required
            className="size-4 shrink-0"
          />
          {label}
        </label>
      ))}
      {error ? (
        <p role="alert" className="text-coral text-xs">
          {error}
        </p>
      ) : null}
    </fieldset>
  );
}
