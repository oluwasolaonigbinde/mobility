import { useNavigation } from "@react-navigation/native";
import { useState } from "react";
import { CHANGE_PASSWORD_COPY, NEW_PASSWORD_HINT } from "@web/lib/auth/password-rules";
import { Button } from "../components/Button";
import { FormMessage } from "../components/FormMessage";
import { PasswordField } from "../components/PasswordField";
import { TextLink } from "../components/TextLink";
import { useSession } from "../runtime/hooks";
import type { ChangePasswordResult } from "../session/session";
import { AuthScreen } from "./AuthScreen";
import { SignOutButton } from "./SignOutButton";

type FieldErrors = Extract<ChangePasswordResult, { status: "invalid" }>["fieldErrors"];

/**
 * The website's /driver/change-password page with its ChangePasswordForm
 * (components/auth/change-password-form.tsx, lib/auth/change-password-action.ts).
 * While the session must change its password this is the only screen the app shows;
 * otherwise Profile opens it, and a change is confirmed here, as on the website.
 */
export function ChangePasswordScreen() {
  const navigation = useNavigation();
  const session = useSession();
  const forced = session.status === "must_change_password";
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [error, setError] = useState<string>();
  const [pending, setPending] = useState(false);
  const [changed, setChanged] = useState(false);

  async function submit() {
    setPending(true);
    setError(undefined);
    setFieldErrors({});
    try {
      const result = await session.changePassword({ currentPassword, newPassword, confirmPassword });
      if (result.status === "invalid") setFieldErrors(result.fieldErrors);
      else if (result.status === "failed") setError(result.error);
      else {
        // A forced change makes the root navigator open the portal at Home instead.
        setCurrentPassword("");
        setNewPassword("");
        setConfirmPassword("");
        if (!forced) setChanged(true);
      }
    } finally {
      setPending(false);
    }
  }

  return (
    <AuthScreen
      title="Change password"
      intro={forced ? "Set your own password before starting a trip." : undefined}
      links={
        <>
          {forced ? null : (
            <TextLink
              title="Back to Profile"
              onPress={() => navigation.navigate("Portal", { screen: "Profile" })}
            />
          )}
          <SignOutButton textStyle={null} />
        </>
      }
    >
      {changed ? (
        <FormMessage tone="success" text={CHANGE_PASSWORD_COPY.changed} />
      ) : (
        <>
          <PasswordField
            label="Current password"
            value={currentPassword}
            onChangeText={setCurrentPassword}
            autoCapitalize="none"
            autoComplete="current-password"
            textContentType="password"
            error={fieldErrors.currentPassword}
          />
          <PasswordField
            label="New password"
            hint={NEW_PASSWORD_HINT}
            value={newPassword}
            onChangeText={setNewPassword}
            autoCapitalize="none"
            autoComplete="new-password"
            textContentType="newPassword"
            error={fieldErrors.newPassword}
          />
          <PasswordField
            label="Confirm new password"
            value={confirmPassword}
            onChangeText={setConfirmPassword}
            autoCapitalize="none"
            autoComplete="new-password"
            textContentType="newPassword"
            error={fieldErrors.confirmPassword}
          />
          <FormMessage text={error} />
          <Button
            title={pending ? "Changing password…" : "Change password"}
            disabled={pending}
            onPress={() => void submit()}
          />
        </>
      )}
    </AuthScreen>
  );
}
