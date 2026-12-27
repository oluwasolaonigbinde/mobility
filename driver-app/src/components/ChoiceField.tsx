import { useState } from "react";
import { Modal, Pressable, ScrollView, StyleSheet, View } from "react-native";
import { colors, fonts, radius, text } from "../theme/tokens";
import { Button } from "./Button";
import { AppText } from "./Text";

export interface Choice {
  value: string;
  label: string;
}

/** A heading over some of the choices, as a web `<optgroup>`. */
export interface ChoiceGroup {
  label: string;
  choices: Choice[];
}

/**
 * The website's `<select>` in a form: a labelled field showing the chosen option (or
 * the placeholder), which opens the options as a list. `groups` follow the ungrouped
 * `choices`, each under its heading.
 */
export function ChoiceField({
  label,
  labelHidden = false,
  placeholder,
  choices,
  groups = [],
  value,
  onChange,
  disabled = false,
}: {
  label: string;
  /** The label is read out but not shown: a caller's own label stands above. */
  labelHidden?: boolean;
  placeholder?: string;
  choices: Choice[];
  groups?: ChoiceGroup[];
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const all = [...choices, ...groups.flatMap((group) => group.choices)];
  const chosen = all.find((choice) => choice.value === value);
  const pick = (next: string) => {
    onChange(next);
    setOpen(false);
  };
  const option = (choice: Choice) => {
    const selected = choice.value === value;
    return (
      <Pressable
        key={choice.value}
        accessibilityRole="radio"
        accessibilityState={{ checked: selected }}
        accessibilityLabel={choice.label}
        onPress={() => pick(choice.value)}
        style={[styles.option, selected ? styles.selected : null]}
      >
        <AppText variant="small">{choice.label}</AppText>
      </Pressable>
    );
  };
  return (
    <View style={styles.wrap}>
      {labelHidden ? null : <AppText style={styles.label}>{label}</AppText>}
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityValue={{ text: chosen?.label ?? placeholder ?? "" }}
        accessibilityState={{ disabled, expanded: open }}
        disabled={disabled}
        onPress={() => setOpen(true)}
        style={[styles.input, disabled ? styles.disabled : null]}
      >
        <AppText style={chosen ? styles.value : styles.placeholder}>{chosen?.label ?? placeholder ?? ""}</AppText>
        <AppText style={styles.chevron}>▾</AppText>
      </Pressable>
      {open ? (
        <Modal transparent animationType="fade" visible onRequestClose={() => setOpen(false)}>
          <View style={styles.backdrop}>
            <View role="dialog" aria-modal accessibilityLabel={label} style={styles.sheet}>
              <AppText variant="h3">{label}</AppText>
              <ScrollView style={styles.list} role="radiogroup">
                {choices.map(option)}
                {groups
                  .filter((group) => group.choices.length > 0)
                  .map((group) => (
                    <View key={group.label} role="group" accessibilityLabel={group.label}>
                      <AppText style={styles.group}>{group.label}</AppText>
                      {group.choices.map(option)}
                    </View>
                  ))}
              </ScrollView>
              <Button title="Cancel" variant="ghost" onPress={() => setOpen(false)} />
            </View>
          </View>
        </Modal>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: 6 },
  label: { fontSize: 13, lineHeight: 18, fontFamily: fonts.sans, color: colors.muted },
  input: {
    minHeight: 44,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.edge,
    backgroundColor: colors.raised,
    paddingHorizontal: 12,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  disabled: { opacity: 0.5 },
  value: { ...text.sm, flexShrink: 1, fontFamily: fonts.sans, color: colors.ink },
  placeholder: { ...text.sm, flexShrink: 1, fontFamily: fonts.sans, color: colors.faint },
  chevron: { ...text.sm, color: colors.muted },
  backdrop: { flex: 1, justifyContent: "center", padding: 16, backgroundColor: "rgba(0, 0, 0, 0.4)" },
  sheet: { maxHeight: "80%", gap: 12, borderRadius: radius.lg, padding: 20, backgroundColor: colors.panel },
  list: { flexGrow: 0 },
  group: { ...text.xs, marginTop: 8, paddingHorizontal: 12, fontFamily: fonts.sansSemibold, color: colors.muted },
  option: { minHeight: 44, justifyContent: "center", paddingHorizontal: 12, borderRadius: radius.lg },
  selected: { backgroundColor: "rgba(37, 111, 26, 0.1)" },
});
