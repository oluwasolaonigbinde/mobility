import { useState } from "react";
import { Pressable, StyleSheet } from "react-native";
import { colors } from "../theme/tokens";
import { Field, type FieldProps } from "./Field";
import { Icon } from "./Icon";

/** The website's `components/ui/password-field.tsx`: a `Field` whose eye button shows or hides what was typed. */
export function PasswordField({
  secret = "password",
  ...props
}: Omit<FieldProps, "secureTextEntry" | "accessory" | "autoCorrect" | "spellCheck"> & {
  /** What the eye button shows and hides, for another private number typed the same way. */
  secret?: string;
}) {
  const [shown, setShown] = useState(false);
  return (
    <Field
      {...props}
      secureTextEntry={!shown}
      // A shown password is plain text to the keyboard: no corrections or suggestions.
      autoCorrect={false}
      spellCheck={false}
      accessory={
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`${shown ? "Hide" : "Show"} ${secret}`}
          accessibilityState={{ selected: shown, disabled: props.editable === false }}
          disabled={props.editable === false}
          onPress={() => setShown((value) => !value)}
          style={styles.eye}
        >
          <Icon name={shown ? "eyeOff" : "eye"} color={colors.muted} />
        </Pressable>
      }
    />
  );
}

const styles = StyleSheet.create({
  eye: { width: 44, height: 44, alignItems: "center", justifyContent: "center" },
});
