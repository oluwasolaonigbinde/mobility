"use client";

import { useActionState } from "react";
import { NEW_PASSWORD_HINT } from "@/lib/auth/password-rules";
import { changePasswordAction, type ChangePasswordState } from "@/lib/auth/change-password-action";
import { Button } from "@/components/ui/button";
import { FormMessage } from "@/components/ui/form-message";
import { PasswordField } from "@/components/ui/password-field";

const initialState: ChangePasswordState = {};

/** Afterwards it says the password is changed; `forced` goes to the person's home page instead. */
export function ChangePasswordForm({ forced = false }: { forced?: boolean }) {
  const [state, action, pending] = useActionState(
    changePasswordAction.bind(null, forced),
    initialState,
  );
  if (state.done) return <FormMessage tone="success">{state.done}</FormMessage>;
  return (
    <form action={action} className="flex flex-col gap-5" noValidate>
      <PasswordField
        label="Current password"
        name="currentPassword"
        autoComplete="current-password"
        required
        error={state.fieldErrors?.currentPassword}
      />
      <PasswordField
        label="New password"
        hint={NEW_PASSWORD_HINT}
        name="newPassword"
        autoComplete="new-password"
        required
        error={state.fieldErrors?.newPassword}
      />
      <PasswordField
        label="Confirm new password"
        name="confirmPassword"
        autoComplete="new-password"
        required
        error={state.fieldErrors?.confirmPassword}
      />
      <FormMessage>{state.error}</FormMessage>
      <Button type="submit" disabled={pending} className="w-full">
        {pending ? "Changing password…" : "Change password"}
      </Button>
    </form>
  );
}
