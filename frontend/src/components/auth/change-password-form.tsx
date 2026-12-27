"use client";

import { useActionState } from "react";
import { NEW_PASSWORD_HINT } from "@/lib/auth/password-rules";
import { changePasswordAction, type ChangePasswordState } from "@/lib/auth/change-password-action";
import { Button } from "@/components/ui/button";
import { FormMessage } from "@/components/ui/form-message";
import { PasswordField } from "@/components/ui/password-field";

const initialState: ChangePasswordState = {};

export function ChangePasswordForm() {
  const [state, action, pending] = useActionState(changePasswordAction, initialState);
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
        {pending ? "Updating password…" : "Update password"}
      </Button>
    </form>
  );
}
