import { useNavigation } from "@react-navigation/native";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { StyleSheet, View } from "react-native";
import { NEW_PASSWORD_HINT } from "@web/lib/auth/password-rules";
import { Button } from "../components/Button";
import { Field } from "../components/Field";
import { PasswordField } from "../components/PasswordField";
import { Message } from "../components/Message";
import { Panel } from "../components/Panel";
import { AppText } from "../components/Text";
import { TextLink } from "../components/TextLink";
import { useApiClients, useEmailLinks } from "../runtime/hooks";
import {
  AccountSetupFlow,
  SETUP_COPY,
  onAccountSetupLink,
  takeAccountSetupLink,
} from "../session/account-setup";
import { colors } from "../theme/tokens";
import { Screen } from "./Screen";

/**
 * The website's /driver-account-setup page (page.tsx, setup-link.tsx, setup-form.tsx).
 * On the phone the link from the approval email is pasted, or handed over by an App
 * Link once those are switched on: its token stays in the flow's memory, the pasted
 * text is emptied straight away, and everything goes when the screen closes. The
 * password part is the web form, with its messages; then, as on the web, sign in.
 */
export function AccountSetupScreen() {
  const navigation = useNavigation();
  const { publicApi } = useApiClients();
  const links = useEmailLinks();
  const read = useRef(links.read);
  useEffect(() => {
    read.current = links.read;
  }, [links]);
  // One flow for as long as the screen is open: the token lives and dies with it.
  const [flow] = useState(() => new AccountSetupFlow(publicApi, (text, kind) => read.current(text, kind)));
  const state = useSyncExternalStore(
    (listener) => flow.subscribe(listener),
    () => flow.getState(),
    () => flow.getState(),
  );
  const [link, setLink] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");

  useEffect(() => {
    const take = () => {
      const handed = takeAccountSetupLink();
      if (!handed) return;
      setLink("");
      setNewPassword("");
      setConfirmPassword("");
      flow.useLink(handed.token);
    };
    take();
    const off = onAccountSetupLink(take);
    return () => {
      off();
      flow.clear();
    };
  }, [flow]);

  async function paste(text: string) {
    setLink(text);
    if (!text.trim()) return;
    // A link that was read is never kept on screen.
    if (await flow.pasteLink(text)) setLink("");
  }

  let body;
  if (state.done) {
    body = (
      <Message tone="success" text={state.done}>
        <TextLink title="Continue to sign in" onPress={() => navigation.navigate("SignIn")} />
      </Message>
    );
  } else if (state.incomplete) {
    body = (
      <View style={styles.form}>
        <AppText role="alert" style={styles.alert}>
          {SETUP_COPY.linkIncomplete}
        </AppText>
        <TextLink title="Return to application information" onPress={() => navigation.navigate("Apply")} />
      </View>
    );
  } else if (!state.hasLink) {
    body = (
      <View style={styles.form}>
        <Field
          label={SETUP_COPY.pasteAction}
          value={link}
          onChangeText={(text) => void paste(text)}
          autoCapitalize="none"
          autoCorrect={false}
          keyboardType="url"
          textContentType="URL"
          importantForAutofill="no"
          placeholder="https://"
        />
        {state.error ? <Message tone="error" text={state.error} /> : null}
      </View>
    );
  } else {
    body = (
      <View style={styles.form}>
        {!state.error ? <Message tone="plain" text={SETUP_COPY.linkAccepted} /> : null}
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
          title={state.pending ? "Setting password…" : "Set password"}
          disabled={state.pending}
          onPress={() => void flow.complete(newPassword, confirmPassword)}
        />
      </View>
    );
  }

  return (
    <Screen variant="standalone">
      <AppText variant="micro" style={styles.eyebrow}>
        Driver account setup
      </AppText>
      <AppText variant="title">Set up your driver account</AppText>
      <AppText variant="muted" style={styles.intro}>
        Choose a password to finish setting up your driver account.
      </AppText>
      <Panel style={styles.panel}>{body}</Panel>
    </Screen>
  );
}

const styles = StyleSheet.create({
  eyebrow: { marginBottom: 12 },
  intro: { marginTop: 12 },
  panel: { marginTop: 32, padding: 24 },
  form: { gap: 20 },
  alert: { fontSize: 14, lineHeight: 20, color: colors.coral },
});
