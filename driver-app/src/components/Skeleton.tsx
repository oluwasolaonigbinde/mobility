import { StyleSheet, View, type DimensionValue } from "react-native";
import { colors, radius } from "../theme/tokens";

/** The website's driver `loading.tsx`: grey blocks while a page's reads run. */
export function LoadingBlocks({ heights = [32, 144, 144] }: { heights?: DimensionValue[] }) {
  return (
    <View accessible role="status" accessibilityLabel="Loading" style={styles.wrap}>
      {heights.map((height, index) => (
        <View key={index} style={[styles.block, { height }, index === 0 ? styles.first : null]} />
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: 16 },
  block: { backgroundColor: colors.raised, borderRadius: radius.lg },
  first: { width: 160 },
});
