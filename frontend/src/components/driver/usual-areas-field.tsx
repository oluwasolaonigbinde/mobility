import { useId } from "react";
import { cx } from "@/lib/cx";
import {
  DISTRICT_NAMES,
  DISTRICTS,
  USUAL_AREAS_LABEL,
  type District,
} from "@/lib/driver/usual-areas";

/** "Where do you usually drive?": a tick box for each district, in every driver form. */
export function UsualAreasField({
  chosen = [],
  error,
  staff = false,
}: {
  chosen?: readonly District[];
  error?: string;
  /** The staff pages' look. */
  staff?: boolean;
}) {
  const errorId = useId();
  return (
    <fieldset aria-describedby={error ? errorId : undefined}>
      <legend
        className={staff ? "staff-field-label mb-1.5" : "text-ink mb-1.5 text-sm font-medium"}
      >
        {USUAL_AREAS_LABEL}
      </legend>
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
