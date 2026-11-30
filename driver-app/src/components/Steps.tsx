import { StyleSheet, View } from "react-native";
import { colors, fonts, radius, text } from "../theme/tokens";
import { AppText } from "./Text";

export interface StepItem {
  key: string;
  title: string;
  detail?: string;
  current?: boolean;
}

/** The website's `components/ui/steps.tsx`: numbered steps, the current one in amber. Stacked, as on a phone. */
export function Steps({ label, items }: { label: string; items: StepItem[] }) {
  return (
    <View role="list" accessibilityLabel={label} style={styles.list}>
      {items.map((item, index) => (
        <View
          key={item.key}
          role="listitem"
          accessibilityState={{ selected: !!item.current }}
          style={[styles.item, item.current ? styles.itemCurrent : null]}
        >
          <View style={[styles.number, item.current ? styles.numberCurrent : null]}>
            <AppText style={[styles.numberText, item.current ? styles.numberTextCurrent : null]}>{index + 1}</AppText>
          </View>
          <View style={styles.body}>
            <AppText style={styles.title}>{item.title}</AppText>
            {item.detail ? <AppText style={styles.detail}>{item.detail}</AppText> : null}
          </View>
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  list: { gap: 12 },
  item: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 12,
    padding: 12,
    borderWidth: 1,
    borderColor: colors.edge,
    borderRadius: radius.lg,
    backgroundColor: colors.raised,
  },
  itemCurrent: { borderColor: colors.amber },
  number: {
    width: 32,
    height: 32,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: colors.edgeStrong,
    alignItems: "center",
    justifyContent: "center",
  },
  numberCurrent: { borderColor: colors.amber, backgroundColor: colors.amber },
  numberText: { ...text.sm, fontFamily: fonts.sansSemibold, color: colors.muted },
  numberTextCurrent: { color: colors.accentInk },
  body: { flex: 1, minWidth: 0 },
  title: { ...text.sm, fontFamily: fonts.sansSemibold, color: colors.ink },
  detail: { ...text.sm, fontFamily: fonts.sans, color: colors.muted, marginTop: 4 },
});
