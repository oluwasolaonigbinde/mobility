"use client";

import { useActionState } from "react";
import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { FormMessage } from "@/components/ui/form-message";
import { requestPasswordResetAction, type PasswordResetRequestState } from "./actions";

const initialState: PasswordResetRequestState = {};

export function PasswordResetRequestForm() {
  const [state, action, pending] = useActionState(requestPasswordResetAction, initialState);
  return (
    <form action={action} className="flex flex-col gap-5" noValidate>
      <Field
        label="Email"
        name="email"
        type="email"
        autoComplete="email"
        defaultValue={state.email}
        placeholder="you@example.com"
        required
      />
      <FormMessage>{state.error}</FormMessage>
      <FormMessage tone="success">{state.done}</FormMessage>
      <Button type="submit" disabled={pending} className="w-full">
        {pending ? "Sending…" : "Send reset instructions"}
      </Button>
    </form>
  );
}
