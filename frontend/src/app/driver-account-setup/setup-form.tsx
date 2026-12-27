"use client";

import Link from "next/link";
import { useActionState } from "react";
import { Button } from "@/components/ui/button";
import { FormMessage } from "@/components/ui/form-message";
import { PasswordField } from "@/components/ui/password-field";
import { NEW_PASSWORD_HINT } from "@/lib/auth/password-rules";
import { completeDriverAccountSetupAction, type DriverAccountSetupState } from "./actions";

const initialState: DriverAccountSetupState = {};

export function DriverAccountSetupForm({ token }: { token: string }) {
  const [state, action, pending] = useActionState(completeDriverAccountSetupAction, initialState);

  return (
    <form action={action} className="flex flex-col gap-5" noValidate>
      {!state.done ? <input type="hidden" name="token" value={token} /> : null}
      <PasswordField
        label="New password"
        hint={NEW_PASSWORD_HINT}
        name="new_password"
        autoComplete="new-password"
        minLength={12}
        required
        disabled={Boolean(state.done)}
      />
      <PasswordField
        label="Confirm new password"
        name="confirm_password"
        autoComplete="new-password"
        minLength={12}
        required
        disabled={Boolean(state.done)}
      />
      <FormMessage>{state.error}</FormMessage>
      {state.done ? (
        <FormMessage tone="success">
          {state.done}
          <Link href="/login" className="mt-2 block underline">
            Continue to sign in
          </Link>
        </FormMessage>
      ) : (
        <Button type="submit" disabled={pending} className="w-full">
          {pending ? "Setting password…" : "Set password"}
        </Button>
      )}
    </form>
  );
}
