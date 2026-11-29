import { useNavigation } from "@react-navigation/native";
import { useState } from "react";
import { StyleSheet, View } from "react-native";
import { Button } from "../components/Button";
import { Field } from "../components/Field";
import { Message } from "../components/Message";
import { Panel } from "../components/Panel";
import { AppText } from "../components/Text";
import { TextLink } from "../components/TextLink";
import { useAppConfig } from "../navigation/AppConfigContext";
import { openWebsitePage } from "../navigation/web-links";
import { useSession } from "../runtime/hooks";
import { SESSION_COPY } from "../session/session";
import { colors } from "../theme/tokens";
import { APP_COPY } from "./app-copy";
import { Screen } from "./Screen";

type FieldErrors = Partial<Record<"email" | "password", string>>;

/**
 * The website's /login page (login/page.tsx + login-form.tsx): heading, the email and
 * password form, "Forgot password?", the application link and the footer. The app adds
 * the other-driver removal confirmation and the session's own lapse messages.
 */
export function SignInScreen() {
  const navigation = useNavigation();
  const { websiteBaseUrl } = useAppConfig();
  const session = useSession();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [error, setError] = useState<string>();
  const [pending, setPending] = useState(false);

  // Why the driver is here: the API refused a non-driver account, or the session ended.
  const lapseMessage =
    session.lapseReason === "not_driver"
      ? SESSION_COPY.driversOnly
      : session.status === "lapsed"
        ? SESSION_COPY.signedOut
        : undefined;

  async function run(action: () => ReturnType<typeof session.login>) {
    setPending(true);
    setError(undefined);
    setFieldErrors({});
    try {
      const result = await action();
      if (result.status === "invalid") setFieldErrors(result.fieldErrors);
      else if (result.status === "failed") setError(result.error);
      // Like the web form, a failed attempt keeps the email and empties the password.
      if (result.status === "invalid" || result.status === "failed") setPassword("");
      // signed_in and must_change_password: the root navigator moves on by itself.
    } finally {
      setPending(false);
    }
  }

  if (session.accountSwitchPending) {
    return (
      <Screen variant="standalone">
        <AppText variant="micro" style={styles.eyebrow}>
          Cardvert by Terrax Media
        </AppText>
        <AppText variant="title">Sign in</AppText>
        <Panel style={styles.panel}>
          <View style={styles.form}>
            <Message tone="error" text={SESSION_COPY.removeOtherTrip} />
            {error ? <Message tone="error" text={error} /> : null}
            <Button
              title={pending ? "Signing in…" : APP_COPY.removeAndSignIn}
              variant="danger"
              disabled={pending}
              onPress={() => void run(() => session.confirmAccountSwitch())}
            />
            <Button
              title={APP_COPY.keepOtherTrip}
              variant="ghost"
              disabled={pending}
              onPress={() => void session.cancelAccountSwitch()}
            />
          </View>
        </Panel>
      </Screen>
    );
  }

  return (
    <Screen variant="standalone">
      <AppText variant="micro" style={styles.eyebrow}>
        Cardvert by Terrax Media
      </AppText>
      <AppText variant="title">Sign in</AppText>
      <AppText variant="label" style={styles.welcome}>
        Welcome to Cardvert
      </AppText>

      <Panel style={styles.panel}>
        <View style={styles.form}>
          {lapseMessage && !error ? <Message tone="error" text={lapseMessage} /> : null}
          <Field
            label="Email"
            value={email}
            onChangeText={setEmail}
            keyboardType="email-address"
            autoCapitalize="none"
            autoCorrect={false}
            autoComplete="email"
            textContentType="emailAddress"
            placeholder="you@company.com"
            error={fieldErrors.email}
          />
          <Field
            label="Password"
            value={password}
            onChangeText={setPassword}
            secureTextEntry
            autoCapitalize="none"
            autoComplete="current-password"
            textContentType="password"
            placeholder="••••••••••••"
            error={fieldErrors.password}
          />
          <TextLink
            title="Forgot password?"
            onPress={() => navigation.navigate("ForgotPassword")}
            style={styles.forgot}
            textStyle={styles.forgotText}
          />
          {error ? <Message tone="error" text={error} /> : null}
          <Button
            title={pending ? "Signing in…" : "Sign in"}
            disabled={pending}
            onPress={() => void run(() => session.login(email, password))}
          />
        </View>
      </Panel>

      <View style={styles.apply}>
        <AppText variant="muted">Want to drive with us?</AppText>
        <TextLink
          title="Start an application →"
          onPress={() => void openWebsitePage(websiteBaseUrl, "apply")}
        />
      </View>

      <AppText variant="micro" style={styles.footer}>
        Terrax Media · Abuja
      </AppText>
    </Screen>
  );
}

const styles = StyleSheet.create({
  eyebrow: { marginBottom: 12, fontWeight: "600" },
  welcome: { marginTop: 12, marginBottom: 32, color: colors.ink },
  panel: { padding: 24 },
  form: { gap: 20 },
  forgot: { alignSelf: "flex-end", marginTop: -12 },
  forgotText: { fontSize: 12, lineHeight: 16 },
  apply: { marginTop: 20, flexDirection: "row", flexWrap: "wrap", justifyContent: "center", alignItems: "center", columnGap: 4 },
  footer: { marginTop: 24, color: colors.faint },
});
