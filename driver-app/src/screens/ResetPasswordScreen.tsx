import { useNavigation } from "@react-navigation/native";
import { useState } from "react";
import { StyleSheet, View } from "react-native";
import { NEW_PASSWORD_HINT } from "@web/lib/auth/password-rules";
import { Button } from "../components/Button";
import { Field } from "../components/Field";
import { PasswordField } from "../components/PasswordField";
import { Message } from "../components/Message";
import { Panel } from "../components/Panel";
import { AppText } from "../components/Text";
import { TextLink } from "../components/TextLink";
import { usePasswordReset } from "../runtime/hooks";
import { RESET_COPY } from "../session/password-reset";
import { APP_COPY } from "./app-copy";
import { Screen } from "./Screen";

/**
 * The website's /reset-password page (page.tsx, reset-link.tsx, reset-form.tsx). On the
 * phone the link from the email is pasted rather than opened (contract §11 item 6):
 * the pasted text is read once, its token stays in the flow's memory, and the field is
 * emptied straight away. The password part is the web form, with its messages.
 */
export function ResetPasswordScreen() {
  const navigation = useNavigation();
  const { state, flow } = usePasswordReset();
  const [link, setLink] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");

  async function paste(text: string) {
    setLink(text);
    if (!text.trim()) return;
    // A usable link is never kept on screen once its token has been read.
    if (await flow.pasteLink(text)) setLink("");
  }

  const requestLink = (title: string) => (
    <TextLink title={title} onPress={() => navigation.navigate("ForgotPassword")} />
  );

  let body;
  if (state.done) {
    body = (
      <Message tone="success" text={state.done}>
        <TextLink title="Continue to sign in" onPress={() => navigation.navigate("SignIn")} />
      </Message>
    );
  } else if (!state.hasLink) {
    body = (
      <View style={styles.form}>
        <Field
          label={RESET_COPY.pasteAction}
          value={link}
          onChangeText={(text) => void paste(text)}
          autoCapitalize="none"
          autoCorrect={false}
          keyboardType="url"
          textContentType="URL"
          placeholder="https://"
        />
        {state.error ? (
          <Message tone="error" text={state.error}>
            {state.requestNewLink
              ? requestLink("Send a new link")
              : state.error === RESET_COPY.linkIncomplete
                ? requestLink("Request a new link")
                : null}
          </Message>
        ) : null}
      </View>
    );
  } else {
    body = (
      <View style={styles.form}>
        {!state.error ? <Message tone="plain" text={APP_COPY.linkAccepted} /> : null}
        <PasswordField
          label="New password"
          hint={NEW_PASSWORD_HINT}
          value={newPassword}
          onChangeText={setNewPassword}
          autoCapitalize="none"
          autoComplete="new-password"
          textContentType="newPassword"
        />
        <PasswordField
          label="Confirm new password"
          value={confirmPassword}
          onChangeText={setConfirmPassword}
          autoCapitalize="none"
          autoComplete="new-password"
          textContentType="newPassword"
        />
        {state.error ? <Message tone="error" text={state.error} /> : null}
        <Button
          title={state.pending ? "Saving…" : "Reset password"}
          disabled={state.pending}
          onPress={() => void flow.complete(newPassword, confirmPassword)}
        />
      </View>
    );
  }

  return (
    <Screen variant="standalone">
      <AppText variant="micro" style={styles.eyebrow}>
        Account recovery
      </AppText>
      <AppText variant="title">Choose a new password</AppText>
      <Panel style={styles.panel}>{body}</Panel>
      <TextLink title="Back to sign in" onPress={() => navigation.navigate("SignIn")} style={styles.back} />
    </Screen>
  );
}

const styles = StyleSheet.create({
  eyebrow: { marginBottom: 12 },
  panel: { marginTop: 32, padding: 24 },
  form: { gap: 20 },
  back: { alignSelf: "center", marginTop: 20 },
});
