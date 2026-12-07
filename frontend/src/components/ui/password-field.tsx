"use client";

import { type InputHTMLAttributes, useId, useState } from "react";
import { cx } from "@/lib/cx";

export interface PasswordFieldProps extends Omit<InputHTMLAttributes<HTMLInputElement>, "type"> {
  label: string;
  error?: string;
}

/** Password input with an eye button that shows or hides what was typed. */
export function PasswordField({ label, error, className, ...props }: PasswordFieldProps) {
  const id = useId();
  const errorId = `${id}-error`;
  const [shown, setShown] = useState(false);
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="text-ink text-sm font-medium">
        {label}
      </label>
      <div className="relative">
        <input
          id={id}
          type={shown ? "text" : "password"}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? errorId : undefined}
          className={cx(
            "bg-raised text-ink placeholder:text-faint h-11 w-full rounded-lg border pr-12 pl-3.5 text-sm",
            "focus:border-amber transition-colors focus:outline-none",
            error ? "border-coral/60" : "border-edge",
            className,
          )}
          {...props}
        />
        {/* The name is inner text, not aria-label, so "Password" still finds only the field. */}
        <button
          type="button"
          aria-pressed={shown}
          onClick={() => setShown((value) => !value)}
          className="text-muted hover:text-ink focus-visible:outline-amber absolute inset-y-0 right-0 flex w-11 items-center justify-center rounded-lg focus-visible:outline-2"
        >
          <svg
            aria-hidden="true"
            viewBox="0 0 24 24"
            className="size-5"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12Z" />
            <circle cx="12" cy="12" r="3" />
            {shown ? <path d="M4 4l16 16" /> : null}
          </svg>
          <span className="sr-only">{shown ? "Hide password" : "Show password"}</span>
        </button>
      </div>
      {error ? (
        <p id={errorId} role="alert" className="text-coral text-xs">
          {error}
        </p>
      ) : null}
    </div>
  );
}
