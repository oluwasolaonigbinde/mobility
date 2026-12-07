"use client";

import { type InputHTMLAttributes, useActionState, useId, useState } from "react";
import Link from "next/link";
import { demoLoginAction, loginAction, type LoginState } from "./actions";
import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { cx } from "@/lib/cx";
import type { DemoLoginRole } from "./demo-role";

const initialState: LoginState = {};

interface PasswordFieldProps extends Omit<InputHTMLAttributes<HTMLInputElement>, "type"> {
  label: string;
  error?: string;
}

/** Password input with an eye button that shows or hides what was typed. */
function PasswordField({ label, error, className, ...props }: PasswordFieldProps) {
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

export function LoginForm({
  demoLoginRole,
  from,
}: {
  demoLoginRole?: DemoLoginRole;
  from?: string;
}) {
  const action = demoLoginRole ? demoLoginAction.bind(null, demoLoginRole) : loginAction;
  const [state, formAction, pending] = useActionState(action, initialState);

  if (demoLoginRole) {
    return (
      <form action={formAction} className="flex flex-col gap-5">
        <input type="hidden" name="from" value={from ?? ""} />
        {state.error ? (
          <p
            role="alert"
            className="border-coral/40 bg-coral/10 text-coral rounded-lg border px-3.5 py-2.5 text-sm"
          >
            {state.error}
          </p>
        ) : null}
        <Button type="submit" disabled={pending} className="w-full">
          {pending ? "Signing in…" : "Sign in"}
        </Button>
      </form>
    );
  }

  return (
    <form action={formAction} className="flex flex-col gap-5" noValidate>
      <input type="hidden" name="from" value={from ?? ""} />
      <Field
        label="Email"
        name="email"
        type="email"
        autoComplete="email"
        placeholder="you@company.com"
        defaultValue={state.email}
        required
        error={state.fieldErrors?.email}
      />
      <PasswordField
        label="Password"
        name="password"
        autoComplete="current-password"
        placeholder="••••••••••••"
        required
        error={state.fieldErrors?.password}
      />
      <Link href="/forgot-password" className="text-amber -mt-3 self-end text-xs hover:underline">
        Forgot password?
      </Link>
      {state.error ? (
        <p
          role="alert"
          className="border-coral/40 bg-coral/10 text-coral rounded-lg border px-3.5 py-2.5 text-sm"
        >
          {state.error}
        </p>
      ) : null}
      <Button type="submit" disabled={pending} className="mt-1 w-full">
        {pending ? "Signing in…" : "Sign in"}
      </Button>
    </form>
  );
}
