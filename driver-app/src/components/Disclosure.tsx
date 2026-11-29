import { useState, type ReactNode } from "react";
import { Pressable, StyleSheet, View, type StyleProp, type ViewStyle } from "react-native";
import { colors, text } from "../theme/tokens";
import { AppText } from "./Text";

/** The website's `<details>`/`<summary>`: a muted line that shows or hides what follows. */
export function Disclosure({
  summary,
  children,
  style,
}: {
  summary: ReactNode;
  children: ReactNode;
  style?: StyleProp<ViewStyle>;
}) {
  const [open, setOpen] = useState(false);
  return (
    <View style={style}>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        onPress={() => setOpen((value) => !value)}
        style={styles.summary}
      >
        {typeof summary === "string" ? <AppText style={styles.label}>{summary}</AppText> : summary}
      </Pressable>
      {open ? children : null}
    </View>
  );
}

const styles = StyleSheet.create({
  summary: { minHeight: 44, justifyContent: "center" },
  label: { ...text.sm, color: colors.muted },
});
