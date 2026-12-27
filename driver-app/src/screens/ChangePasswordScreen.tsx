import { useNavigation } from "@react-navigation/native";
import { useState } from "react";
import { StyleSheet, View } from "react-native";
import { NEW_PASSWORD_HINT } from "@web/lib/auth/password-rules";
import { Button } from "../components/Button";
import { PasswordField } from "../components/PasswordField";
import { Panel } from "../components/Panel";
import { AppText } from "../components/Text";
import { TextLink } from "../components/TextLink";
import { useSession } from "../runtime/hooks";
import type { ChangePasswordResult } from "../session/session";
import { colors } from "../theme/tokens";
import { SignOutButton } from "./SignOutButton";
import { Screen } from "./Screen";

type FieldErrors = Extract<ChangePasswordResult, { status: "invalid" }>["fieldErrors"];

/**
 * The website's /driver/change-password page with its ChangePasswordForm
 * (components/auth/change-password-form.tsx, lib/auth/change-password-action.ts).
 * While the session must change its password this is the only screen the app shows;
 * otherwise Profile opens it, and a change goes Home, as the website redirects there.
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

  async function submit() {
    setPending(true);
    setError(undefined);
    setFieldErrors({});
    try {
      const result = await session.changePassword({ currentPassword, newPassword, confirmPassword });
      if (result.status === "invalid") setFieldErrors(result.fieldErrors);
      else if (result.status === "failed") setError(result.error);
      else {
        // Changed: a forced change makes the root navigator open the portal; otherwise
        // go Home. Either way the driver lands Home, as the web redirects there.
        setCurrentPassword("");
        setNewPassword("");
        setConfirmPassword("");
        if (!forced) navigation.navigate("Portal", { screen: "Home" });
      }
    } finally {
      setPending(false);
    }
  }

  return (
    <Screen variant="standalone">
      <Panel style={styles.panel}>
        <AppText variant="micro" style={styles.eyebrow}>
          Driver account
        </AppText>
        <AppText variant="h1" style={styles.heading}>
          Change password
        </AppText>
        <AppText variant="muted" style={styles.intro}>
          {forced
            ? "Set your own password before starting a trip."
            : "Choose a password you don’t use anywhere else."}
        </AppText>
        <View style={styles.form}>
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
          {error ? (
            <AppText role="alert" style={styles.error}>
              {error}
            </AppText>
          ) : null}
          <Button
            title={pending ? "Updating password…" : "Update password"}
            disabled={pending}
            onPress={() => void submit()}
          />
        </View>
        {!forced ? (
          <TextLink
            title="Back to Profile"
            onPress={() => navigation.navigate("Portal", { screen: "Profile" })}
            style={styles.back}
            textStyle={styles.backText}
          />
        ) : null}
        <View style={styles.signOut}>
          <SignOutButton />
        </View>
      </Panel>
    </Screen>
  );
}

const styles = StyleSheet.create({
  panel: { padding: 28 },
  eyebrow: { marginBottom: 8, color: colors.cyan },
  heading: { marginBottom: 8 },
  intro: { marginBottom: 24 },
  form: { gap: 20 },
  error: { fontSize: 14, lineHeight: 20, color: colors.coral },
  back: { marginTop: 12, alignSelf: "flex-start" },
  backText: { color: colors.green, textDecorationLine: "underline" },
  signOut: { marginTop: 20, alignItems: "center" },
});
