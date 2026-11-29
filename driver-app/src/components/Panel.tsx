import { StyleSheet, View, type ViewProps } from "react-native";
import { colors, panelShadow, radius } from "../theme/tokens";

/** The website's `components/ui/panel.tsx` with the driver portal's 1.25rem radius. */
export function Panel({ style, ...props }: ViewProps) {
  return <View style={[styles.panel, style]} {...props} />;
}

const styles = StyleSheet.create({
  panel: {
    borderRadius: radius.panel,
    borderWidth: 1,
    borderColor: colors.edge,
    backgroundColor: colors.panel,
    padding: 20,
    ...panelShadow,
  },
});
