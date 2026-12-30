"use client";

import { useActionState, useState } from "react";
import Link from "next/link";
import { AuthLink, AuthPage } from "@/components/auth/auth-page";
import { Button } from "@/components/ui/button";
import { ContactText } from "@/components/ui/contact-text";
import { Field } from "@/components/ui/field";
import { FormMessage } from "@/components/ui/form-message";
import { useFocusFirstError } from "@/components/ui/use-focus-first-error";
import { useStandingAnswer } from "@/components/ui/use-standing-answer";
import { registerCompanyAction, type CompanyKind, type RegisterCompanyState } from "./actions";

const initialState: RegisterCompanyState = {};

/** Registering a company: the form, then only where to look next. */
export function RegisterForm({
  kind,
  title,
  intro,
}: {
  kind: CompanyKind;
  title: string;
  intro: string;
}) {
  const [state, action, pending] = useActionState(
    registerCompanyAction.bind(null, kind),
    initialState,
  );
  const form = useFocusFirstError(state);
  const { said, onChange } = useStandingAnswer(state);
  /** The answer already read, once the person chose to use a different email. */
  const [left, setLeft] = useState<RegisterCompanyState>();
  if (state.sentTo && state !== left)
    return (
      <AuthPage title="Check your email">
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
          <Button type="button" variant="ghost" onClick={() => setLeft(state)}>
            Use a different email
          </Button>
        </div>
      </AuthPage>
    );
  return (
    <AuthPage
      title={title}
      intro={intro}
      links={
        <>
          <AuthLink href="/login" question="Already registered?">
            Sign in
          </AuthLink>
          <AuthLink href="/register" question="Not what you need?">
            See every way to register
          </AuthLink>
        </>
      }
    >
      <form
        ref={form}
        action={action}
        onChange={onChange}
        className="flex flex-col gap-5"
        noValidate
        data-feedback-private
      >
        <Field
          label="Company name"
          name="company_name"
          autoComplete="organization"
          maxLength={255}
          defaultValue={state.values?.company_name}
          required
          error={said(state.fieldErrors?.company_name, "company_name")}
        />
        <Field
          label="Your name"
          name="contact_name"
          autoComplete="name"
          maxLength={255}
          defaultValue={state.values?.contact_name}
          required
          error={said(state.fieldErrors?.contact_name, "contact_name")}
        />
        <Field
          label="Email"
          name="email"
          type="email"
          autoComplete="email"
          maxLength={254}
          defaultValue={state.values?.email}
          autoFocus={Boolean(left)}
          required
          error={said(state.fieldErrors?.email, "email")}
        />
        <Field
          label="Phone"
          name="phone"
          type="tel"
          autoComplete="tel"
          maxLength={32}
          defaultValue={state.values?.phone}
          required
          error={said(state.fieldErrors?.phone, "phone")}
        />
        <FormMessage>
          {said(state.error) ? <ContactText>{state.error}</ContactText> : null}
        </FormMessage>
        <Button type="submit" disabled={pending} className="w-full">
          {pending ? "Sending…" : "Register"}
        </Button>
      </form>
    </AuthPage>
  );
}
