import { type ComponentProps, type ReactNode, useId } from "react";
import { cx } from "@/lib/cx";

interface Label {
  label: string;
  error?: string;
}

type FieldProps = ComponentProps<"input"> & Label;

/** The sentence-case label above a control and its error below. */
function Labelled({ id, label, error, children }: Label & { id: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="text-ink text-sm font-medium">
        {label}
      </label>
      {children}
      {error ? (
        <p id={`${id}-error`} role="alert" className="text-coral text-xs">
          {error}
        </p>
      ) : null}
    </div>
  );
}

/** The box itself: one edge, ground, focus and error wiring for every kind of control. */
const control = (id: string, error: string | undefined, className: string | undefined) => ({
  id,
  "aria-invalid": error ? true : undefined,
  "aria-describedby": error ? `${id}-error` : undefined,
  className: cx(
    "bg-raised text-ink placeholder:text-faint w-full rounded-lg border px-3.5 text-sm",
    "focus:border-amber transition-colors focus:outline-none",
    error ? "border-coral/60" : "border-edge",
    className,
  ),
});

export function Field({ label, error, className, ...props }: FieldProps) {
  const id = useId();
  return (
    <Labelled id={id} label={label} error={error}>
      <input {...control(id, error, cx("h-11", className))} {...props} />
    </Labelled>
  );
}

export function TextareaField({
  label,
  error,
  className,
  ...props
}: ComponentProps<"textarea"> & Label) {
  const id = useId();
  return (
    <Labelled id={id} label={label} error={error}>
      <textarea {...control(id, error, cx("py-2.5", className))} {...props} />
    </Labelled>
  );
}

export function SelectField({
  label,
  error,
  className,
  ...props
}: ComponentProps<"select"> & Label) {
  const id = useId();
  return (
    <Labelled id={id} label={label} error={error}>
      <select {...control(id, error, cx("h-11", className))} {...props} />
    </Labelled>
  );
}
