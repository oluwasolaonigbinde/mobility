import { useState } from "react";
import { Pressable, StyleSheet } from "react-native";
import { colors } from "../theme/tokens";
import { Field, type FieldProps } from "./Field";
import { Icon } from "./Icon";

/** The website's `components/ui/password-field.tsx`: a `Field` whose eye button shows or hides what was typed. */
export function PasswordField(props: Omit<FieldProps, "secureTextEntry" | "accessory">) {
  const [shown, setShown] = useState(false);
  return (
    <Field
      {...props}
      secureTextEntry={!shown}
      accessory={
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={shown ? "Hide password" : "Show password"}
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
