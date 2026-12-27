"use client";

import { type InputHTMLAttributes, useId, useState } from "react";
import { cx } from "@/lib/cx";

interface PasswordInputProps extends Omit<InputHTMLAttributes<HTMLInputElement>, "type"> {
  /** What the eye button shows and hides, for another private number typed the same way. */
  secret?: string;
}

/** Password input with an eye button that shows or hides what was typed. */
export function PasswordInput({
  className,
  disabled,
  secret = "password",
  ...props
}: PasswordInputProps) {
  const [shown, setShown] = useState(false);
  return (
    <div className="relative">
      {/* The marker keeps a shown password out of feedback screenshots (capture.ts); the rest
          stops a shown password being corrected, capitalised or sent to a spell checker. */}
      <input
        type={shown ? "text" : "password"}
        data-password-input
        autoCapitalize="none"
        autoCorrect="off"
        spellCheck={false}
        disabled={disabled}
        // `!`: room for the eye button even under a form's own input padding (`.staff-field`).
        className={cx("pr-12!", className)}
        {...props}
      />
      {/* The name is inner text, not aria-label, so the field's label still finds only the field. */}
      <button
        type="button"
        aria-pressed={shown}
        disabled={disabled}
        onClick={() => setShown((value) => !value)}
        className="text-muted hover:text-ink focus-visible:outline-amber absolute inset-y-0 right-0 flex w-11 items-center justify-center rounded-lg focus-visible:outline-2 disabled:opacity-50"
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
        <span className="sr-only">{`${shown ? "Hide" : "Show"} ${secret}`}</span>
      </button>
    </div>
  );
}

interface PasswordFieldProps extends PasswordInputProps {
  label: string;
  error?: string;
  /** A rule to know before typing; the error takes its place. */
  hint?: string;
}

/** `Field` for a password: the same label, error and look, plus the eye button. */
export function PasswordField({ label, error, hint, className, ...props }: PasswordFieldProps) {
  const id = useId();
  const noteId = `${id}-note`;
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="text-ink text-sm font-medium">
        {label}
      </label>
      <PasswordInput
        id={id}
        aria-invalid={error ? true : undefined}
        aria-describedby={error || hint ? noteId : undefined}
        className={cx(
          "bg-raised text-ink placeholder:text-faint h-11 w-full rounded-lg border pl-3.5 text-sm",
          "focus:border-amber transition-colors focus:outline-none",
          error ? "border-coral/60" : "border-edge",
          className,
        )}
        {...props}
      />
      {error ? (
        <p id={noteId} role="alert" className="text-coral text-xs">
          {error}
        </p>
      ) : hint ? (
        <p id={noteId} className="text-muted text-xs">
          {hint}
        </p>
      ) : null}
    </div>
  );
}
