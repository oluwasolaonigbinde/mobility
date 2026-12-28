import { StyleSheet, View } from "react-native";
import type { StatusTone } from "@web/lib/driver/assignments";
import { colors, radius } from "../theme/tokens";
import { AppText } from "./Text";

/** The website's `components/ui/status-chip.tsx` (`micro` text in a tinted pill). */
export function StatusChip({ tone = "default", label }: { tone?: StatusTone; label: string }) {
  return (
    <View style={[styles.chip, chip[tone]]}>
      <AppText variant="micro" style={text[tone]}>
        {label}
      </AppText>
    </View>
  );
}

const styles = StyleSheet.create({
  chip: {
    alignSelf: "flex-start",
    borderWidth: 1,
    borderRadius: radius.full,
    paddingHorizontal: 10,
    paddingVertical: 4,
  },
});

const chip = StyleSheet.create({
  default: { borderColor: "rgba(154, 169, 149, 0.6)", backgroundColor: colors.raised },
  amber: { borderColor: colors.terraxGold, backgroundColor: "rgba(242, 201, 76, 0.2)" },
  cyan: { borderColor: "rgba(40, 105, 97, 0.4)", backgroundColor: "rgba(40, 105, 97, 0.1)" },
  green: { borderColor: "rgba(37, 111, 26, 0.4)", backgroundColor: "rgba(37, 111, 26, 0.1)" },
  coral: { borderColor: "rgba(176, 32, 48, 0.4)", backgroundColor: "rgba(176, 32, 48, 0.1)" },
});

const text = StyleSheet.create({
  default: { color: colors.muted },
  amber: { color: colors.terraxGoldInk },
  cyan: { color: colors.cyan },
  green: { color: colors.green },
  coral: { color: colors.coral },
});
