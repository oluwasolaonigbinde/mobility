import { useNavigation } from "@react-navigation/native";
import { useState } from "react";
import { StyleSheet } from "react-native";
import { Button } from "../components/Button";
import { Field } from "../components/Field";
import { FormMessage } from "../components/FormMessage";
import { PasswordField } from "../components/PasswordField";
import { AppText } from "../components/Text";
import { TextLink } from "../components/TextLink";
import { useSession } from "../runtime/hooks";
import { SESSION_COPY } from "../session/session";
import { APP_COPY } from "./app-copy";
import { AuthScreen } from "./AuthScreen";

type FieldErrors = Partial<Record<"email" | "password", string>>;

/**
 * The website's /login page (login/page.tsx + login-form.tsx): heading, the email and
 * password form, "Forgot password?" and the application link. The app adds the other-driver
 * removal confirmation and the session's own lapse messages.
 */
export function SignInScreen() {
  const navigation = useNavigation();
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
      <AuthScreen title="Sign in">
        <FormMessage text={SESSION_COPY.removeOtherTrip} />
        <FormMessage text={error} />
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
      </AuthScreen>
    );
  }

  return (
    <AuthScreen
      title="Sign in"
      intro="Welcome to Cardvert"
      links={
        <>
          <AppText variant="muted">New to Cardvert?</AppText>
          <TextLink title="Apply to drive" onPress={() => navigation.navigate("Apply")} />
        </>
      }
    >
      <FormMessage text={error ? undefined : lapseMessage} />
      <Field
        label="Email"
        value={email}
        onChangeText={setEmail}
        keyboardType="email-address"
        autoCapitalize="none"
        autoCorrect={false}
        autoComplete="email"
        textContentType="emailAddress"
        error={fieldErrors.email}
      />
      <PasswordField
        label="Password"
        value={password}
        onChangeText={setPassword}
        autoCapitalize="none"
        autoComplete="current-password"
        textContentType="password"
        error={fieldErrors.password}
      />
      <TextLink
        title="Forgot password?"
        onPress={() => navigation.navigate("ForgotPassword")}
        style={styles.forgot}
      />
      <FormMessage text={error} />
      <Button
        title={pending ? "Signing in…" : "Sign in"}
        disabled={pending}
        onPress={() => void run(() => session.login(email, password))}
      />
    </AuthScreen>
  );
}

const styles = StyleSheet.create({
  // Its own 44pt of height already spaces it from the field and the button.
  forgot: { alignSelf: "flex-end", marginVertical: -12 },
});
