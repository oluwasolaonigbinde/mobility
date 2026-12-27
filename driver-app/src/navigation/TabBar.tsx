import type { BottomTabBarProps } from "@react-navigation/bottom-tabs";
import { Pressable, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Icon, type IconName } from "../components/Icon";
import { AppText } from "../components/Text";
import { colors, fonts } from "../theme/tokens";

/**
 * The web driver's `components/driver/tab-bar.tsx` (same tabs, icons and labels), plus Help
 * last. Six tabs fit a 360-point-wide phone: the longest label, Earnings, is about 50
 * points at 12 points in Inter Medium, inside a 60-point tab.
 */
export const TABS = [
  { name: "Home", label: "Home", icon: "home" },
  { name: "Jobs", label: "Jobs", icon: "megaphone" },
  { name: "Track", label: "Track", icon: "pin" },
  { name: "Earnings", label: "Earnings", icon: "wallet" },
  { name: "Profile", label: "Profile", icon: "user" },
  { name: "Help", label: "Help", icon: "help" },
] as const satisfies readonly { name: string; label: string; icon: IconName }[];

/** Its line, padding, icon and label; the phone's own bottom inset comes on top. */
export const TAB_BAR_HEIGHT = 57;

export function TabBar({ state, navigation }: BottomTabBarProps) {
  const insets = useSafeAreaInsets();
  return (
    <View accessibilityLabel="Driver app" style={[styles.bar, { paddingBottom: insets.bottom }]}>
      {state.routes.map((route, index) => {
        const tab = TABS.find((item) => item.name === route.name);
        if (!tab) return null;
        const active = state.index === index;
        const color = active ? colors.amber : colors.muted;
        return (
          <Pressable
            key={route.key}
            accessibilityRole="tab"
            accessibilityState={{ selected: active }}
            accessibilityLabel={tab.label}
            style={styles.tab}
            onPress={() => {
              const event = navigation.emit({ type: "tabPress", target: route.key, canPreventDefault: true });
              if (!active && !event.defaultPrevented) navigation.navigate(route.name);
            }}
          >
            <Icon name={tab.icon} size={18} color={color} />
            <AppText style={[styles.label, { color }]}>{tab.label}</AppText>
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  bar: {
    flexDirection: "row",
    borderTopWidth: 1,
    borderTopColor: colors.edge,
    backgroundColor: "rgba(255, 255, 255, 0.95)",
  },
  tab: { flex: 1, alignItems: "center", gap: 2, paddingVertical: 10 },
  label: { fontSize: 12, lineHeight: 16, fontFamily: fonts.sansMedium },
});
