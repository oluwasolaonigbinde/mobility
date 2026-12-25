import { Pressable, StyleSheet, View } from "react-native";
import { colors, radius } from "../theme/tokens";
import { AppText } from "./Text";

/** The website's radio fieldset: a question and its answers, one line each. */
export function RadioChoice({
  label,
  options,
  value,
  disabled = false,
  onChange,
}: {
  label: string;
  options: { id: string; label: string }[];
  /** Undefined until the driver chooses. */
  value: string | undefined;
  disabled?: boolean;
  onChange: (id: string) => void;
}) {
  return (
    <View role="radiogroup" accessibilityLabel={label} style={styles.group}>
      <AppText variant="small">{label}</AppText>
      {options.map((option) => {
        const checked = value === option.id;
        return (
          <Pressable
            key={option.id}
            accessibilityRole="radio"
            accessibilityLabel={option.label}
            accessibilityState={{ checked, disabled }}
            disabled={disabled}
            onPress={() => onChange(option.id)}
            style={styles.radio}
          >
            <View style={[styles.dot, checked ? styles.dotChecked : null]}>
              {checked ? <View style={styles.dotInner} /> : null}
            </View>
            <AppText variant="small">{option.label}</AppText>
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  group: { borderWidth: 1, borderColor: colors.edge, borderRadius: radius.lg, padding: 16, gap: 4 },
  radio: { flexDirection: "row", alignItems: "center", gap: 8, minHeight: 44 },
  dot: {
    width: 20,
    height: 20,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: colors.edgeStrong,
    alignItems: "center",
    justifyContent: "center",
  },
  dotChecked: { borderColor: colors.green },
  dotInner: { width: 10, height: 10, borderRadius: 5, backgroundColor: colors.green },
});
