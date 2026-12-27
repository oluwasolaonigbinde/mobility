import { StyleSheet, View, type StyleProp, type ViewStyle } from "react-native";
import type { EarningsLine } from "@web/lib/driver/daily-earnings";
import { colors, figure, fonts, text } from "../theme/tokens";
import { AppText } from "./Text";

const TONES: Record<EarningsLine["tone"], string> = {
  paid: colors.green,
  held: colors.terraxGoldInk,
  returned: colors.coral,
  plain: colors.muted,
};

/** The website's `components/driver/money-line.tsx`: where money stands, with its own amount when it has one. */
export function MoneyLine({ line, style }: { line: EarningsLine; style?: StyleProp<ViewStyle> }) {
  return (
    <View style={[styles.line, style]}>
      <AppText style={[styles.words, { color: TONES[line.tone] }]}>{line.text}</AppText>
      {line.amount ? <AppText style={styles.amount}>{line.amount}</AppText> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  line: { flexDirection: "row", justifyContent: "space-between", gap: 12, flexShrink: 1 },
  words: { ...text.sm, flexShrink: 1, fontFamily: fonts.sans },
  amount: { ...text.sm, ...figure, color: colors.ink },
});
