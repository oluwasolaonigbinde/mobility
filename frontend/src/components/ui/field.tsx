import { type ComponentProps, type ReactNode, useId } from "react";
import { cx } from "@/lib/cx";

interface Label {
  label: string;
  /** One short line below the control. */
  hint?: string;
  error?: string;
}

type FieldProps = ComponentProps<"input"> & Label;

/** The sentence-case label above a control, with its hint and its error below. */
function Labelled({
  id,
  label,
  hint,
  error,
  children,
}: Label & { id: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="text-ink text-sm font-medium">
        {label}
      </label>
      {children}
      {hint ? (
        <p id={`${id}-hint`} className="text-muted text-xs">
          {hint}
        </p>
      ) : null}
      {error ? (
        <p id={`${id}-error`} role="alert" className="text-coral text-xs">
          {error}
        </p>
      ) : null}
    </div>
  );
}

/** The box itself: one edge, ground, focus and error wiring for every kind of control. */
const control = (
  id: string,
  { hint, error }: Pick<Label, "hint" | "error">,
  className: string | undefined,
) => ({
  id,
  "aria-invalid": error ? true : undefined,
  "aria-describedby":
    [hint && `${id}-hint`, error && `${id}-error`].filter(Boolean).join(" ") || undefined,
  className: cx(
    "bg-raised text-ink placeholder:text-faint w-full rounded-lg border px-3.5 text-sm",
    "focus:border-amber transition-colors focus:outline-none",
    error ? "border-coral/60" : "border-edge",
    className,
  ),
});

export function Field({ label, hint, error, className, ...props }: FieldProps) {
  const id = useId();
  return (
    <Labelled id={id} label={label} hint={hint} error={error}>
      <input {...control(id, { hint, error }, cx("h-11", className))} {...props} />
    </Labelled>
  );
}

export function TextareaField({
  label,
  hint,
  error,
  className,
  ...props
}: ComponentProps<"textarea"> & Label) {
  const id = useId();
  return (
    <Labelled id={id} label={label} hint={hint} error={error}>
      <textarea {...control(id, { hint, error }, cx("py-2.5", className))} {...props} />
    </Labelled>
  );
}

export function SelectField({
  label,
  hint,
  error,
  className,
  ...props
}: ComponentProps<"select"> & Label) {
  const id = useId();
  return (
    <Labelled id={id} label={label} hint={hint} error={error}>
      <select {...control(id, { hint, error }, cx("h-11", className))} {...props} />
    </Labelled>
  );
}
