"use client";

import { useActionState } from "react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { registerCompanyAction, type CompanyKind, type RegisterCompanyState } from "./actions";

const initialState: RegisterCompanyState = {};

export function RegisterForm({ kind }: { kind: CompanyKind }) {
  const [state, action, pending] = useActionState(
    registerCompanyAction.bind(null, kind),
    initialState,
  );
  if (state.sentTo)
    return (
      <div className="flex flex-col gap-4 text-sm">
        <p role="status" className="text-green wrap-anywhere" data-feedback-private>
          Check {state.sentTo}. We&apos;ve emailed you what to do next.
        </p>
        <p className="text-muted">
          Nothing after a few minutes? Look in your spam folder. If you already have an account,{" "}
          <Link href="/login" className="underline">
            sign in
          </Link>{" "}
          or{" "}
          <Link href="/forgot-password" className="underline">
            reset your password
          </Link>{" "}
          instead.
        </p>
        {/* A full page load, so the form starts again. */}
        <form action={kind === "fleet" ? "/register/fleet" : "/register"}>
          <button type="submit" className="underline">
            Use a different email
          </button>
        </form>
      </div>
    );
  return (
    <form action={action} className="flex flex-col gap-5" noValidate data-feedback-private>
      <Field
        label="Company name"
        name="company_name"
        autoComplete="organization"
        maxLength={255}
        defaultValue={state.values?.company_name}
        required
        error={state.fieldErrors?.company_name}
      />
      <Field
        label="Your name"
        name="contact_name"
        autoComplete="name"
        maxLength={255}
        defaultValue={state.values?.contact_name}
        required
        error={state.fieldErrors?.contact_name}
      />
      <Field
        label="Email"
        name="email"
        type="email"
        autoComplete="email"
        maxLength={254}
        defaultValue={state.values?.email}
        required
        error={state.fieldErrors?.email}
      />
      <Field
        label="Phone"
        name="phone"
        type="tel"
        autoComplete="tel"
        maxLength={32}
        defaultValue={state.values?.phone}
        required
        error={state.fieldErrors?.phone}
      />
      {state.error ? (
        <p role="alert" className="text-coral text-sm">
          {state.error}
        </p>
      ) : null}
      <Button type="submit" disabled={pending} className="w-full">
        {pending ? "Sending…" : "Register"}
      </Button>
    </form>
  );
}
