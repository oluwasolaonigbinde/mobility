import { useNavigation } from "@react-navigation/native";
import { useEffect, useState } from "react";
import { StyleSheet, View } from "react-native";
import { Panel } from "../components/Panel";
import { AppText } from "../components/Text";
import { TextLink } from "../components/TextLink";
import { readPhoneReadiness } from "../tracking/phone-check";
import { colors } from "../theme/tokens";
import { APP_COPY } from "./app-copy";

/**
 * The website's PhonePrompt (components/driver/phone-prompt.tsx). The web asks once
 * to add Cardvert to the Home Screen; the app shows it while the phone is not yet set
 * up to track (location, notifications or battery), until "Got it".
 */
export function PhonePrompt() {
  const navigation = useNavigation();
  const [needed, setNeeded] = useState(false);
  const [dismissed, setDismissed] = useState(false);

  useEffect(() => {
    let live = true;
    readPhoneReadiness()
      .then((phone) => {
        if (live)
          setNeeded(!phone.preciseLocation || !phone.notifications || phone.batteryUnrestricted === false);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, []);

  if (!needed || dismissed) return null;
  return (
    <Panel accessibilityLabel="Phone setup" style={styles.panel}>
      <AppText variant="small">{APP_COPY.phonePrompt}</AppText>
      <View style={styles.row}>
        <TextLink title="Check this phone" onPress={() => navigation.navigate("PhoneCheck")} />
        <TextLink
          title="Got it"
          role="button"
          onPress={() => setDismissed(true)}
          textStyle={styles.gotIt}
        />
      </View>
    </Panel>
  );
}

const styles = StyleSheet.create({
  panel: { padding: 16 },
  // The 44-point links reach into the card's own space below.
  row: { marginTop: 4, marginBottom: -12, flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12 },
  gotIt: { color: colors.ink },
});
