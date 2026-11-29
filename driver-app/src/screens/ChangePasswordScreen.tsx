import { useState } from "react";
import { StyleSheet, View } from "react-native";
import { Button } from "../components/Button";
import { Field } from "../components/Field";
import { Panel } from "../components/Panel";
import { AppText } from "../components/Text";
import { TextLink } from "../components/TextLink";
import { useAppConfig } from "../navigation/AppConfigContext";
import { openWebsitePage } from "../navigation/web-links";
import { useSession } from "../runtime/hooks";
import type { ChangePasswordResult } from "../session/session";
import { colors } from "../theme/tokens";
import { SignOutButton } from "./SignOutButton";
import { Screen } from "./Screen";

type FieldErrors = Extract<ChangePasswordResult, { status: "invalid" }>["fieldErrors"];

/**
 * The website's /driver/change-password page with its ChangePasswordForm
 * (components/auth/change-password-form.tsx, lib/auth/change-password-action.ts).
 * While the session must change its password this is the only screen the app shows.
 */
export function ChangePasswordScreen() {
  const { websiteBaseUrl } = useAppConfig();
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
        // Changed: the root navigator opens the portal, as the web redirects home.
        setCurrentPassword("");
        setNewPassword("");
        setConfirmPassword("");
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
          <Field
            label="Current password"
            value={currentPassword}
            onChangeText={setCurrentPassword}
            secureTextEntry
            autoCapitalize="none"
            autoComplete="current-password"
            textContentType="password"
            error={fieldErrors.currentPassword}
          />
          <Field
            label="New password"
            value={newPassword}
            onChangeText={setNewPassword}
            secureTextEntry
            autoCapitalize="none"
            autoComplete="new-password"
            textContentType="newPassword"
            error={fieldErrors.newPassword}
          />
          <Field
            label="Confirm new password"
            value={confirmPassword}
            onChangeText={setConfirmPassword}
            secureTextEntry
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
            onPress={() => void openWebsitePage(websiteBaseUrl, "profile")}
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
