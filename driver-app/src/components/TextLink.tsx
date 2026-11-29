import { Pressable, StyleSheet, type StyleProp, type TextStyle, type ViewStyle } from "react-native";
import { colors, fonts, text } from "../theme/tokens";
import { AppText } from "./Text";

/**
 * A text link (the web's `<Link className="text-amber ...">`), with a touch area of at
 * least 44 points however small the words are.
 */
export function TextLink({
  title,
  onPress,
  accessibilityLabel,
  role = "link",
  style,
  textStyle,
}: {
  title: string;
  onPress: () => void;
  accessibilityLabel?: string;
  role?: "link" | "button";
  style?: StyleProp<ViewStyle>;
  textStyle?: StyleProp<TextStyle>;
}) {
  return (
    <Pressable
      accessibilityRole={role}
      accessibilityLabel={accessibilityLabel ?? title}
      onPress={onPress}
      hitSlop={8}
      style={({ pressed }) => [styles.touch, pressed ? styles.pressed : null, style]}
    >
      <AppText style={[styles.label, textStyle]}>{title}</AppText>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  touch: { minHeight: 44, minWidth: 44, justifyContent: "center" },
  pressed: { opacity: 0.7 },
  label: { ...text.sm, fontFamily: fonts.sansMedium, color: colors.amber },
});
