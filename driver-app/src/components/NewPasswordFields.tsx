import { useState } from "react";
import { NEW_PASSWORD_HINT, type NewPasswordRefusal } from "@web/lib/auth/password-rules";
import { Button } from "./Button";
import { FormMessage } from "./FormMessage";
import { PasswordField } from "./PasswordField";

/** The website's `components/auth/password-link-page.tsx` form: the password an emailed link sets. */
export function NewPasswordFields({
  refusal,
  pending,
  onSubmit,
}: {
  refusal: NewPasswordRefusal;
  pending: boolean;
  onSubmit: (newPassword: string, confirmPassword: string) => void;
}) {
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const typing = { autoCapitalize: "none", autoComplete: "new-password", textContentType: "newPassword" } as const;
  return (
    <>
      <PasswordField
        label="New password"
        hint={NEW_PASSWORD_HINT}
        value={newPassword}
        onChangeText={setNewPassword}
        error={refusal.fieldErrors?.newPassword}
        {...typing}
      />
      <PasswordField
        label="Confirm new password"
        value={confirmPassword}
        onChangeText={setConfirmPassword}
        error={refusal.fieldErrors?.confirmPassword}
        {...typing}
      />
      <FormMessage text={refusal.error} />
      <Button
        title={pending ? "Saving…" : "Set password"}
        disabled={pending}
        onPress={() => onSubmit(newPassword, confirmPassword)}
      />
    </>
  );
}
