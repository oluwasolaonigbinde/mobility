import { useNavigation } from "@react-navigation/native";
import { useState } from "react";
import { StyleSheet, View } from "react-native";
import { Button } from "../components/Button";
import { Field } from "../components/Field";
import { Message } from "../components/Message";
import { Panel } from "../components/Panel";
import { AppText } from "../components/Text";
import { TextLink } from "../components/TextLink";
import { useApiClients } from "../runtime/hooks";
import { RESET_COPY, requestPasswordReset, type ResetRequestState } from "../session/password-reset";
import { Screen } from "./Screen";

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
    <Screen variant="standalone">
      <AppText variant="micro" style={styles.eyebrow}>
        Account recovery
      </AppText>
      <AppText variant="title">Reset your password</AppText>
      <AppText variant="muted" style={styles.intro}>
        Enter your email and we’ll send you a link to choose a new password.
      </AppText>
      <Panel style={styles.panel}>
        <View style={styles.form}>
          <Field
            label="Email"
            value={email}
            onChangeText={setEmail}
            keyboardType="email-address"
            autoCapitalize="none"
            autoCorrect={false}
            autoComplete="email"
            textContentType="emailAddress"
            placeholder="you@example.com"
          />
          {state.error ? <Message tone="error" text={state.error} /> : null}
          {state.done ? <Message tone="success" text={state.done} /> : null}
          <Button
            title={pending ? "Sending…" : "Send reset instructions"}
            disabled={pending}
            onPress={() => void submit()}
          />
          <TextLink
            title={RESET_COPY.pasteAction}
            onPress={() => navigation.navigate("ResetPassword")}
            style={styles.center}
          />
        </View>
      </Panel>
      <TextLink title="Back to sign in" onPress={() => navigation.navigate("SignIn")} style={styles.back} />
    </Screen>
  );
}

const styles = StyleSheet.create({
  eyebrow: { marginBottom: 12 },
  intro: { marginTop: 12, marginBottom: 32 },
  panel: { padding: 24 },
  form: { gap: 20 },
  center: { alignSelf: "center" },
  back: { alignSelf: "center", marginTop: 20 },
});
