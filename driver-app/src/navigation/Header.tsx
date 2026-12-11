import { Pressable, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { BrandWordmark } from "../components/BrandWordmark";
import { NotificationBell, useNotificationAnchor } from "../notifications/NotificationCenter";
import { colors } from "../theme/tokens";

/** The web driver header: wordmark (to Home) and the notification bell. Help is a tab. */
export function Header({ onHome }: { onHome: () => void }) {
  const insets = useSafeAreaInsets();
  const setAnchorBottom = useNotificationAnchor();
  return (
    <View
      onLayout={(event) => setAnchorBottom(event.nativeEvent.layout.y + event.nativeEvent.layout.height)}
      style={[styles.header, { paddingTop: Math.max(insets.top, 12) }]}
    >
      <Pressable accessibilityRole="link" accessibilityLabel="Cardvert home" onPress={onHome} style={styles.home}>
        <BrandWordmark />
      </Pressable>
      <NotificationBell />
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
  home: { minHeight: 44, justifyContent: "center" },
});
