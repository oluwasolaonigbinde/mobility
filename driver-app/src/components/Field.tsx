import { useId, useState } from "react";
import { StyleSheet, TextInput, View, type TextInputProps } from "react-native";
import { colors, fonts, radius, text } from "../theme/tokens";
import { AppText } from "./Text";

export interface FieldProps extends TextInputProps {
  label: string;
  error?: string;
}

/** The website's `components/ui/field.tsx`: sentence-case label, raised input, coral error. */
export function Field({ label, error, style, onFocus, onBlur, ...props }: FieldProps) {
  const id = useId();
  const [focused, setFocused] = useState(false);
  return (
    <View style={styles.wrap}>
      <AppText variant="label" nativeID={`${id}-label`}>
        {label}
      </AppText>
      <TextInput
        accessibilityLabel={label}
        accessibilityLabelledBy={`${id}-label`}
        placeholderTextColor={colors.faint}
        onFocus={(event) => {
          setFocused(true);
          onFocus?.(event);
        }}
        onBlur={(event) => {
          setFocused(false);
          onBlur?.(event);
        }}
        style={[
          styles.input,
          { borderColor: error ? "rgba(176, 32, 48, 0.6)" : focused ? colors.amber : colors.edge },
          style,
        ]}
        {...props}
      />
      {error ? (
        <AppText accessibilityRole="alert" style={styles.error}>
          {error}
        </AppText>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: 6 },
  input: {
    minHeight: 44,
    borderRadius: radius.lg,
    borderWidth: 1,
    paddingHorizontal: 14,
    backgroundColor: colors.raised,
    color: colors.ink,
    fontFamily: fonts.sans,
    ...text.sm,
  },
  error: { ...text.xs, color: colors.coral },
});
