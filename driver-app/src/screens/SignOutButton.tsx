import { useState } from "react";
import { StyleSheet, View, type StyleProp, type TextStyle, type ViewStyle } from "react-native";
import { Button } from "../components/Button";
import { Message } from "../components/Message";
import { AppText } from "../components/Text";
import { TextLink } from "../components/TextLink";
import { useSession, useTrip } from "../runtime/hooks";
import { SESSION_COPY } from "../session/session";
import { colors } from "../theme/tokens";
import { APP_COPY } from "./app-copy";

/**
 * The website's SessionLogoutButton (components/driver/logout-button.tsx): signs out
 * on every device, and only a confirmed reply counts. The app first warns that the
 * website is signed out too, and refuses while a trip or unsent points are on the
 * phone (contract P4).
 */
export function SignOutButton({
  textStyle = styles.label,
  style,
}: {
  textStyle?: StyleProp<TextStyle>;
  style?: StyleProp<ViewStyle>;
}) {
  const session = useSession();
  const { state: trip } = useTrip();
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string>();
  const [pending, setPending] = useState(false);

  function ask() {
    setError(undefined);
    // An open trip is known on screen already; no need to warn before refusing.
    if (trip?.trip) setError(SESSION_COPY.signOutDuringTrip);
    else setConfirming(true);
  }

  async function signOut() {
    setPending(true);
    try {
      const result = await session.logout();
      // signed_out: the root navigator shows Sign in.
      if (result.status !== "signed_out") setError(result.error);
    } finally {
      setPending(false);
      setConfirming(false);
    }
  }

  return (
    <View style={[styles.wrap, style]}>
      {confirming ? (
        <View style={styles.confirm}>
          <Message tone="plain" text={APP_COPY.signOutWarning} />
          <Button
            title={pending ? "Signing out…" : APP_COPY.signOutConfirm}
            variant="danger"
            disabled={pending}
            onPress={() => void signOut()}
          />
          <Button
            title={APP_COPY.signOutCancel}
            variant="ghost"
            disabled={pending}
            onPress={() => setConfirming(false)}
          />
        </View>
      ) : (
        <TextLink title="Sign out" role="button" onPress={ask} textStyle={textStyle} />
      )}
      {error ? (
        <AppText role="alert" style={styles.error}>
          {error}
        </AppText>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { alignItems: "center", gap: 8, alignSelf: "stretch" },
  confirm: { gap: 12, alignSelf: "stretch" },
  label: { color: colors.muted },
  error: { fontSize: 14, lineHeight: 20, color: colors.coral },
});
