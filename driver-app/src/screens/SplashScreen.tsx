import { ActivityIndicator, StyleSheet, View } from "react-native";
import { BrandWordmark } from "../components/BrandWordmark";
import { colors } from "../theme/tokens";

/** While the saved session is read from the phone. */
export function SplashScreen() {
  return (
    <View accessible role="status" accessibilityLabel="Loading" style={styles.wrap}>
      <BrandWordmark />
      <ActivityIndicator color={colors.amber} />
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { flex: 1, alignItems: "center", justifyContent: "center", gap: 24, backgroundColor: colors.bg },
});
