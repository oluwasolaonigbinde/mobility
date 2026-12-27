"use client";

import { useActionState } from "react";
import { AuthLink, AuthPage } from "@/components/auth/auth-page";
import { Button } from "@/components/ui/button";
import { ContactText } from "@/components/ui/contact-text";
import { Field } from "@/components/ui/field";
import { FormMessage } from "@/components/ui/form-message";
import { requestPasswordResetAction, type PasswordResetRequestState } from "./actions";

const initialState: PasswordResetRequestState = {};

export function PasswordResetRequestForm() {
  const [state, action, pending] = useActionState(requestPasswordResetAction, initialState);
  return (
    <AuthPage
      title="Reset your password"
      intro={
        state.done
          ? undefined
          : "Enter your email and we’ll send you a link to choose a new password."
      }
      links={<AuthLink href="/login">Back to sign in</AuthLink>}
    >
      {state.done ? (
        <div className="flex flex-col gap-5">
          <FormMessage tone="success">{state.done}</FormMessage>
          {/* A full page load, so the form starts again. */}
          <form action="/forgot-password">
            <Button type="submit" variant="ghost" className="w-full">
              Use a different email
            </Button>
          </form>
        </div>
      ) : (
        <form action={action} className="flex flex-col gap-5" noValidate>
          <Field
            label="Email"
            name="email"
            type="email"
            autoComplete="email"
            defaultValue={state.email}
            required
            error={state.emailError}
          />
          <FormMessage>{state.error ? <ContactText>{state.error}</ContactText> : null}</FormMessage>
          <Button type="submit" disabled={pending} className="w-full">
            {pending ? "Sending…" : "Email me a link"}
          </Button>
        </form>
      )}
    </AuthPage>
  );
}
