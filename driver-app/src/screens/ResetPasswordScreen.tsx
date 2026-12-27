import { useNavigation } from "@react-navigation/native";
import { useState } from "react";
import { Button } from "../components/Button";
import { Field } from "../components/Field";
import { FormMessage } from "../components/FormMessage";
import { Message } from "../components/Message";
import { NewPasswordFields } from "../components/NewPasswordFields";
import { TextLink } from "../components/TextLink";
import { usePasswordReset } from "../runtime/hooks";
import { RESET_COPY } from "../session/password-reset";
import { APP_COPY } from "./app-copy";
import { AuthScreen } from "./AuthScreen";

/**
 * The website's /reset-password page (`components/auth/password-link-page.tsx`). On the
 * phone the link from the email is pasted rather than opened (contract §11 item 6):
 * the pasted text is read once, its token stays in the flow's memory, and the field is
 * emptied straight away. The password part is the web form, with its messages.
 */
export function ResetPasswordScreen() {
  const navigation = useNavigation();
  const { state, flow } = usePasswordReset();
  const [link, setLink] = useState("");

  async function paste(text: string) {
    setLink(text);
    if (!text.trim()) return;
    // A usable link is never kept on screen once its token has been read.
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
  } else if (!state.hasLink) {
    body = (
      <>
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
        <FormMessage text={state.error} />
        {state.requestNewLink || state.error === RESET_COPY.linkIncomplete ? (
          <TextLink title="Get a new link" onPress={() => navigation.navigate("ForgotPassword")} />
        ) : null}
      </>
    );
  } else {
    body = (
      <>
        {state.error || state.fieldErrors ? null : <Message tone="plain" text={APP_COPY.linkAccepted} />}
        <NewPasswordFields
          refusal={state}
          pending={state.pending}
          onSubmit={(newPassword, confirmPassword) => void flow.complete(newPassword, confirmPassword)}
        />
      </>
    );
  }

  return (
    <AuthScreen
      title="Choose a new password"
      links={
        state.done ? undefined : (
          <TextLink title="Back to sign in" onPress={() => navigation.navigate("SignIn")} />
        )
      }
    >
      {body}
    </AuthScreen>
  );
}
