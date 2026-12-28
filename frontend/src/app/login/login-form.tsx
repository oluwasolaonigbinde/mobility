"use client";

import { useActionState } from "react";
import Link from "next/link";
import { demoLoginAction, loginAction, type LoginState } from "./actions";
import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { FormMessage } from "@/components/ui/form-message";
import { PasswordField } from "@/components/ui/password-field";
import type { DemoLoginRole } from "./demo-role";

const initialState: LoginState = {};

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
        <FormMessage>{state.error}</FormMessage>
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
        defaultValue={state.email}
        required
        error={state.fieldErrors?.email}
      />
      <PasswordField
        label="Password"
        name="password"
        autoComplete="current-password"
        required
        error={state.fieldErrors?.password}
      />
      <Link
        href="/forgot-password"
        className="text-amber -my-3 inline-flex min-h-11 items-center self-end text-sm font-medium hover:underline"
      >
        Forgot password?
      </Link>
      <FormMessage>{state.error}</FormMessage>
      <Button type="submit" disabled={pending} className="mt-1 w-full">
        {pending ? "Signing in…" : "Sign in"}
      </Button>
    </form>
  );
}
