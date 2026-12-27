import { StyleSheet, View } from "react-native";
import { colors, fonts, text } from "../theme/tokens";
import { Icon } from "./Icon";
import { AppText } from "./Text";

export interface StepItem {
  key: string;
  title: string;
  done?: boolean;
  current?: boolean;
}

/** The website's `components/ui/steps.tsx` as on a phone: one row, ticks for done steps, only the current one named. */
export function Steps({ label, items }: { label: string; items: StepItem[] }) {
  const current = items.findIndex((item) => item.current);
  return (
    <View
      role="list"
      accessibilityLabel={current < 0 ? label : `${label}: step ${current + 1} of ${items.length}`}
      style={styles.list}
    >
      {items.map((item, index) => {
        const last = index === items.length - 1;
        return (
          <View
            key={item.key}
            role="listitem"
            accessible
            accessibilityLabel={item.done ? `${item.title}, done` : item.title}
            accessibilityState={{ selected: !!item.current }}
            style={[styles.item, last ? null : styles.itemWide]}
          >
            <View
              style={[
                styles.number,
                item.done ? styles.numberDone : null,
                item.current ? styles.numberCurrent : null,
              ]}
            >
              {item.done ? (
                <Icon name="check" size={16} color={colors.amber} />
              ) : (
                <AppText style={[styles.numberText, item.current ? styles.numberTextCurrent : null]}>
                  {index + 1}
                </AppText>
              )}
            </View>
            {item.current ? <AppText style={styles.title}>{item.title}</AppText> : null}
            {last ? null : <View style={styles.line} />}
          </View>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  list: { flexDirection: "row", alignItems: "center", gap: 8 },
  item: { flexDirection: "row", alignItems: "center", gap: 8, flexShrink: 1 },
  itemWide: { flexGrow: 1 },
  number: {
    width: 32,
    height: 32,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: colors.edgeStrong,
    flexShrink: 0,
    alignItems: "center",
    justifyContent: "center",
  },
  numberDone: { borderColor: colors.amber },
  numberCurrent: { borderColor: colors.amber, backgroundColor: colors.amber },
  numberText: { ...text.sm, fontFamily: fonts.sansSemibold, color: colors.muted },
  numberTextCurrent: { color: colors.accentInk },
  title: { ...text.sm, fontFamily: fonts.sansSemibold, color: colors.ink, flexShrink: 1 },
  line: { flexGrow: 1, minWidth: 16, height: 1, backgroundColor: colors.edge },
});
