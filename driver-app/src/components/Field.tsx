import { type ReactNode, useId, useState } from "react";
import { StyleSheet, TextInput, View, type TextInputProps } from "react-native";
import { colors, fonts, radius, text } from "../theme/tokens";
import { AppText } from "./Text";

export interface FieldProps extends TextInputProps {
  label: string;
  error?: string;
  /** A control inside the input's right edge, such as a password's eye button. */
  accessory?: ReactNode;
}

/** The website's `components/ui/field.tsx`: sentence-case label, raised input, coral error. */
export function Field({ label, error, accessory, style, onFocus, onBlur, ...props }: FieldProps) {
  const id = useId();
  const [focused, setFocused] = useState(false);
  const input = (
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
        accessory ? styles.withAccessory : null,
        { borderColor: error ? "rgba(176, 32, 48, 0.6)" : focused ? colors.amber : colors.edge },
        style,
      ]}
      {...props}
    />
  );
  return (
    <View style={styles.wrap}>
      <AppText variant="label" nativeID={`${id}-label`}>
        {label}
      </AppText>
      {accessory ? (
        <View>
          {input}
          <View style={styles.accessory}>{accessory}</View>
        </View>
      ) : (
        input
      )}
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
  withAccessory: { paddingRight: 48 },
  accessory: { position: "absolute", top: 0, right: 0, bottom: 0, justifyContent: "center" },
  error: { ...text.xs, color: colors.coral },
});
