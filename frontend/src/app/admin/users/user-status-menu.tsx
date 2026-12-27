"use client";

import { ActionDialog, DialogField } from "@/components/staff/action-dialog";
import { PasswordInput } from "@/components/ui/password-field";
import type { components } from "@/lib/api/schema";
import { updateUserStatusAction } from "./actions";

/** One opposite action per state of a staff login: suspend an active one, restore the rest. */
export function UserStatusMenu({
  userId,
  name,
  status,
}: {
  userId: string;
  name: string;
  status: components["schemas"]["UserStatus"];
}) {
  // An invited login starts when its person signs in, never from here.
  if (status === "invited") return null;
  if (status === "active")
    return (
      <ActionDialog
        label="Suspend"
        variant="danger"
        tone="danger"
        title={`Suspend ${name}?`}
        description="They are signed out now and can't sign in until you restore them."
        confirmLabel="Suspend"
        action={async () => {
          const { error } = await updateUserStatusAction({ userId, status: "suspended" });
          return error ? { error } : { done: `${name} suspended.` };
        }}
      />
    );
  return (
    <ActionDialog
      label="Restore"
      variant="secondary"
      title={`Restore ${name}?`}
      description="They sign in with the password they had."
      confirmLabel="Restore"
      action={async (form) => {
        const { error } = await updateUserStatusAction({
          userId,
          status: "active",
          current_password: String(form.get("current_password")),
        });
        return error ? { error } : { done: `${name} restored.` };
      }}
    >
      <DialogField label="Your password">
        <PasswordInput name="current_password" autoComplete="current-password" required />
      </DialogField>
    </ActionDialog>
  );
}
