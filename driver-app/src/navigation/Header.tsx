import { Pressable, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { BrandWordmark } from "../components/BrandWordmark";
import { Icon } from "../components/Icon";
import { AppText } from "../components/Text";
import { colors } from "../theme/tokens";

/** The web driver header: wordmark (to Home), "Help" and the notification bell. */
export function Header({
  onHome,
  onHelp,
  onNotifications,
}: {
  onHome: () => void;
  onHelp: () => void;
  onNotifications: () => void;
}) {
  const insets = useSafeAreaInsets();
  return (
    <View style={[styles.header, { paddingTop: Math.max(insets.top, 12) }]}>
      <Pressable accessibilityRole="link" accessibilityLabel="Cardvert home" onPress={onHome} style={styles.home}>
        <BrandWordmark />
      </Pressable>
      <View style={styles.actions}>
        <Pressable accessibilityRole="link" accessibilityLabel="Help" onPress={onHelp} style={styles.action}>
          <AppText variant="label" style={styles.muted}>
            Help
          </AppText>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Notifications"
          onPress={onNotifications}
          style={styles.action}
        >
          <Icon name="bell" color={colors.muted} />
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
    paddingHorizontal: 16,
    paddingBottom: 12,
    borderBottomWidth: 1,
    borderBottomColor: colors.edge,
    backgroundColor: "rgba(255, 255, 255, 0.9)",
  },
  actions: { flexDirection: "row", alignItems: "center", gap: 4 },
  home: { minHeight: 44, justifyContent: "center" },
  // At least 44 points to touch, as every control in the app.
  action: { minHeight: 44, minWidth: 44, paddingHorizontal: 8, borderRadius: 4, alignItems: "center", justifyContent: "center" },
  muted: { color: colors.muted },
});
