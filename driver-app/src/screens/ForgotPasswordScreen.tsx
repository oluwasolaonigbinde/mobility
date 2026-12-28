import { useNavigation } from "@react-navigation/native";
import { useState } from "react";
import { StyleSheet } from "react-native";
import { Button } from "../components/Button";
import { Field } from "../components/Field";
import { FormMessage } from "../components/FormMessage";
import { TextLink } from "../components/TextLink";
import { useApiClients } from "../runtime/hooks";
import { RESET_COPY, requestPasswordReset, type ResetRequestState } from "../session/password-reset";
import { AuthScreen } from "./AuthScreen";

/**
 * The website's /forgot-password page (page.tsx + request-form.tsx). The app adds a
 * link to the paste-the-link reset screen, because the emailed link opens the website.
 */
export function ForgotPasswordScreen() {
  const navigation = useNavigation();
  const { publicApi } = useApiClients();
  const [email, setEmail] = useState("");
  const [state, setState] = useState<ResetRequestState>({});
  const [pending, setPending] = useState(false);

  async function submit() {
    setPending(true);
    try {
      const next = await requestPasswordReset(publicApi, email);
      setState(next);
      if (next.email !== undefined) setEmail(next.email);
    } finally {
      setPending(false);
    }
  }

  return (
    <AuthScreen
      title="Reset your password"
      intro={state.done ? undefined : "Enter your email and we’ll send you a link to choose a new password."}
      links={<TextLink title="Back to sign in" onPress={() => navigation.navigate("SignIn")} />}
    >
      {state.done ? (
        <>
          <FormMessage tone="success" text={state.done} />
          <Button title={RESET_COPY.pasteAction} onPress={() => navigation.navigate("ResetPassword")} />
          <Button
            title="Use a different email"
            variant="ghost"
            onPress={() => {
              setEmail("");
              setState({});
            }}
          />
        </>
      ) : (
        <>
          <Field
            label="Email"
            value={email}
            onChangeText={setEmail}
            keyboardType="email-address"
            autoCapitalize="none"
            autoCorrect={false}
            autoComplete="email"
            textContentType="emailAddress"
            error={state.emailError}
          />
          <FormMessage contact text={state.error} />
          <Button
            title={pending ? "Sending…" : "Email me a link"}
            disabled={pending}
            onPress={() => void submit()}
          />
          <TextLink
            title={RESET_COPY.pasteAction}
            onPress={() => navigation.navigate("ResetPassword")}
            style={styles.center}
          />
        </>
      )}
    </AuthScreen>
  );
}

const styles = StyleSheet.create({
  center: { alignSelf: "center" },
});
