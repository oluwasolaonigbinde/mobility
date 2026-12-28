import { useNavigation } from "@react-navigation/native";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Button } from "../components/Button";
import { Field } from "../components/Field";
import { FormMessage } from "../components/FormMessage";
import { Message } from "../components/Message";
import { NewPasswordFields } from "../components/NewPasswordFields";
import { TextLink } from "../components/TextLink";
import { useApiClients, useEmailLinks } from "../runtime/hooks";
import {
  AccountSetupFlow,
  SETUP_COPY,
  onAccountSetupLink,
  takeAccountSetupLink,
} from "../session/account-setup";
import { AuthScreen } from "./AuthScreen";

/**
 * The website's /driver-account-setup page (`components/auth/password-link-page.tsx`).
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
  // Another link handed over starts with empty password fields.
  const [fields, setFields] = useState(0);

  useEffect(() => {
    const take = () => {
      const handed = takeAccountSetupLink();
      if (!handed) return;
      setLink("");
      setFields((count) => count + 1);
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
      <>
        <FormMessage tone="success" text={state.done} />
        <Button title="Sign in" onPress={() => navigation.navigate("SignIn")} />
      </>
    );
  } else if (state.incomplete) {
    body = <FormMessage contact text={SETUP_COPY.linkIncomplete} />;
  } else if (!state.hasLink) {
    body = (
      <>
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
        <FormMessage contact text={state.error} />
        {state.linkSpent ? <TextLink title="Sign in" onPress={() => navigation.navigate("SignIn")} /> : null}
      </>
    );
  } else {
    body = (
      <>
        {state.error || state.fieldErrors ? null : <Message tone="plain" text={SETUP_COPY.linkAccepted} />}
        <NewPasswordFields
          key={fields}
          refusal={state}
          pending={state.pending}
          onSubmit={(newPassword, confirmPassword) => void flow.complete(newPassword, confirmPassword)}
        />
      </>
    );
  }

  return <AuthScreen title="Set up your driver account">{body}</AuthScreen>;
}
