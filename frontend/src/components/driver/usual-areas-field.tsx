import { useId } from "react";
import { cx } from "@/lib/cx";
import {
  DISTRICT_NAMES,
  DISTRICTS,
  USUAL_AREAS_HINT,
  USUAL_AREAS_LABEL,
  type District,
} from "@/lib/driver/usual-areas";

/** A driver's usual areas: a tick box for each district, in every form that asks. */
export function UsualAreasField({
  chosen = [],
  error,
  staff = false,
}: {
  chosen?: readonly District[];
  error?: string;
  /** The staff pages' look and words. */
  staff?: boolean;
}) {
  const id = useId();
  const hintId = staff ? undefined : `${id}-hint`;
  const errorId = error ? `${id}-error` : undefined;
  return (
    <fieldset aria-describedby={cx(hintId, errorId) || undefined}>
      <legend
        className={staff ? "staff-field-label mb-1.5" : "text-ink mb-1.5 text-sm font-medium"}
      >
        {staff ? "Usual areas" : USUAL_AREAS_LABEL}
      </legend>
      {hintId ? (
        <p id={hintId} className="text-muted mb-2 text-sm">
          {USUAL_AREAS_HINT}
        </p>
      ) : null}
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
        {DISTRICTS.map((district) => (
          <label
            key={district}
            className={
              staff
                ? "staff-check"
                : cx(
                    "bg-raised text-ink flex min-h-11 items-center gap-2.5 rounded-lg border px-3 text-sm",
                    error ? "border-coral/60" : "border-edge",
                  )
            }
          >
            <input
              type="checkbox"
              name="usual_areas"
              value={district}
              defaultChecked={chosen.includes(district)}
              className="size-4 shrink-0"
            />
            {DISTRICT_NAMES[district]}
          </label>
        ))}
      </div>
      {error ? (
        <p id={errorId} role="alert" className="text-coral mt-1.5 text-xs">
          {error}
        </p>
      ) : null}
    </fieldset>
  );
}
