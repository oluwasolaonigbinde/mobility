"use client";

import { ActionDialog, DialogField } from "@/components/staff/action-dialog";
import { PasswordInput } from "@/components/ui/password-field";
import { setTemporaryPasswordAction } from "../../../users/actions";

/**
 * A Super Admin replaces another staff member's password (REQ-365). Both passwords are
 * forgotten when the pop-up closes: its fields exist only while it is open.
 */
export function TemporaryPassword({ userId, name }: { userId: string; name: string }) {
  return (
    <ActionDialog
      label="Set temporary password"
      variant="secondary"
      title={`Set a temporary password for ${name}?`}
      description="They are signed out everywhere and must choose their own password at the next sign-in. Give them this password yourself."
      confirmLabel="Set password"
      action={async (form) => {
        const { error } = await setTemporaryPasswordAction({
          userId,
          password: String(form.get("password")),
          current_password: String(form.get("current_password")),
        });
        return error ? { error } : { done: `Temporary password set for ${name}.` };
      }}
    >
      <DialogField label="Temporary password" hint="At least 12 characters.">
        <input name="password" type="text" autoComplete="off" required />
      </DialogField>
      <DialogField label="Your password">
        <PasswordInput name="current_password" autoComplete="current-password" required />
      </DialogField>
    </ActionDialog>
  );
}
