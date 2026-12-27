import type { ReactNode } from "react";
import { StyleSheet, View } from "react-native";
import { colors, text } from "../theme/tokens";
import { Icon } from "./Icon";
import { AppText } from "./Text";

/** The website's `components/ui/done.tsx`: the line that says an action worked. Nothing when empty. */
export function Done({ children }: { children?: ReactNode }) {
  if (!children) return null;
  return (
    <View style={styles.done}>
      <Icon name="check" size={16} color={colors.green} />
      <AppText role="status" accessibilityLiveRegion="polite" style={styles.words}>
        {children}
      </AppText>
    </View>
  );
}

const styles = StyleSheet.create({
  done: { flexDirection: "row", alignItems: "center", gap: 6 },
  words: { ...text.sm, flexShrink: 1, color: colors.green },
});
