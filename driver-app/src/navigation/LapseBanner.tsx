import { useNavigation } from "@react-navigation/native";
import { Pressable, StyleSheet } from "react-native";
import { AppText } from "../components/Text";
import { LAPSE_ALERT_BODY, LAPSE_ALERT_TITLE } from "../engine/copy";
import { colors, fonts, text } from "../theme/tokens";

/** The on-screen twin of the lapse notification (contract P5): one tap to Sign in. */
export function LapseBanner() {
  const navigation = useNavigation();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={LAPSE_ALERT_TITLE}
      accessibilityHint={LAPSE_ALERT_BODY}
      onPress={() => navigation.navigate("SignIn")}
      style={({ pressed }) => [styles.banner, pressed ? styles.pressed : null]}
    >
      <AppText style={styles.title}>{LAPSE_ALERT_TITLE}</AppText>
      <AppText style={styles.body}>{LAPSE_ALERT_BODY}</AppText>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  banner: {
    minHeight: 44,
    justifyContent: "center",
    paddingHorizontal: 16,
    paddingVertical: 10,
    backgroundColor: colors.coral,
  },
  pressed: { opacity: 0.85 },
  title: { ...text.sm, fontFamily: fonts.sansSemibold, color: colors.accentInk },
  body: { ...text.xs, color: colors.accentInk },
});
