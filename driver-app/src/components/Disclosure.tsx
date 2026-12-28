import { useState, type ReactNode } from "react";
import { Pressable, StyleSheet, View, type StyleProp, type ViewStyle } from "react-native";
import { colors, text } from "../theme/tokens";
import { Icon } from "./Icon";
import { AppText } from "./Text";

/**
 * The website's `<details>`/`<summary>`: a line that shows or hides what follows, with an
 * arrow at its end that turns while it is open.
 */
export function Disclosure({
  summary,
  children,
  open: startOpen = false,
  style,
}: {
  summary: ReactNode;
  children: ReactNode;
  /** Open from the start. */
  open?: boolean;
  style?: StyleProp<ViewStyle>;
}) {
  const [open, setOpen] = useState(startOpen);
  return (
    <View style={style}>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        onPress={() => setOpen((value) => !value)}
        style={styles.summary}
      >
        <View style={styles.words}>
          {typeof summary === "string" ? <AppText style={styles.label}>{summary}</AppText> : summary}
        </View>
        <View style={open ? styles.turned : null}>
          <Icon name="down" color={colors.muted} />
        </View>
      </Pressable>
      {open ? children : null}
    </View>
  );
}

const styles = StyleSheet.create({
  summary: { minHeight: 44, flexDirection: "row", alignItems: "center", gap: 12 },
  words: { flex: 1, minWidth: 0 },
  turned: { transform: [{ rotate: "180deg" }] },
  label: { ...text.sm, color: colors.muted },
});
