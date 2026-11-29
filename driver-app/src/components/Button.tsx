import { Pressable, StyleSheet, Text, type PressableProps, type StyleProp, type ViewStyle } from "react-native";
import { colors, fonts, radius, text } from "../theme/tokens";

type Variant = "primary" | "ghost" | "danger";

export interface ButtonProps extends Omit<PressableProps, "style" | "children"> {
  title: string;
  variant?: Variant;
  /** `large` is the driver pages' full-width 56px action (`h-14 w-full text-base`). */
  size?: "default" | "large";
  style?: StyleProp<ViewStyle>;
}

/** The website's `components/ui/button.tsx` variants. */
export function Button({ title, variant = "primary", size = "default", disabled, style, ...props }: ButtonProps) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled: !!disabled }}
      disabled={disabled}
      style={({ pressed }) => [
        styles.base,
        size === "large" ? styles.large : null,
        styles[variant],
        pressed && !disabled ? pressedStyles[variant] : null,
        disabled ? styles.disabled : null,
        style,
      ]}
      {...props}
    >
      <Text style={[styles.label, size === "large" ? styles.largeLabel : null, labelColor[variant]]}>{title}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  base: {
    minHeight: 44,
    paddingHorizontal: 20,
    borderRadius: radius.lg,
    alignItems: "center",
    justifyContent: "center",
    flexDirection: "row",
    gap: 8,
  },
  large: { minHeight: 56, width: "100%" },
  primary: { backgroundColor: colors.amber },
  ghost: { backgroundColor: colors.raised, borderWidth: 1, borderColor: colors.edge },
  danger: { backgroundColor: "rgba(176, 32, 48, 0.1)", borderWidth: 1, borderColor: "rgba(176, 32, 48, 0.4)" },
  disabled: { opacity: 0.5 },
  label: { ...text.sm, fontFamily: fonts.sansMedium },
  largeLabel: { ...text.base },
});

const pressedStyles = StyleSheet.create({
  primary: { backgroundColor: colors.amberSoft },
  ghost: { borderColor: colors.edgeStrong },
  danger: { backgroundColor: "rgba(176, 32, 48, 0.15)" },
});

const labelColor = StyleSheet.create({
  primary: { color: colors.accentInk },
  ghost: { color: colors.ink },
  danger: { color: colors.coral },
});
