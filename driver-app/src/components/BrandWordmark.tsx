import { Image, StyleSheet, View } from "react-native";
import { AppText } from "./Text";
// The website's own image, bundled from ../frontend/public (never copied).
import terraxMark from "../../../frontend/public/brand/terrax/terrax-mark.jpg";

/** The website's `components/shell/brand-wordmark.tsx`. */
export function BrandWordmark() {
  return (
    <View style={styles.row}>
      <Image source={terraxMark} accessibilityLabel="Terrax Media" style={styles.mark} resizeMode="contain" />
      <AppText variant="h2">Cardvert</AppText>
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center", gap: 12 },
  mark: { width: 40, height: 32 },
});
