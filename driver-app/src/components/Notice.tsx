import { Pressable, StyleSheet, View } from "react-native";
import { Panel } from "./Panel";
import { AppText } from "./Text";

/** The website's `components/driver/data-unavailable.tsx` ("Can't load this right now"). */
export function Notice({
  title,
  detail,
  onRetry,
}: {
  title: string;
  detail: string;
  onRetry?: () => void;
}) {
  return (
    <Panel style={styles.panel}>
      {/* One alert for the words; the retry button stays its own control. */}
      <View accessible role="alert">
        <AppText variant="micro">Can&apos;t load this right now</AppText>
        <AppText variant="h3" style={styles.title}>
          {title}
        </AppText>
        <AppText variant="muted" style={styles.detail}>
          {detail}
        </AppText>
      </View>
      {onRetry ? (
        <Pressable accessibilityRole="button" onPress={onRetry} style={styles.retry}>
          <AppText variant="micro">Reconnect and try again →</AppText>
        </Pressable>
      ) : null}
    </Panel>
  );
}

const styles = StyleSheet.create({
  panel: { padding: 24 },
  title: { marginTop: 8 },
  detail: { marginTop: 8, lineHeight: 24 },
  retry: { marginTop: 8, alignSelf: "flex-start", minHeight: 44, justifyContent: "center" },
});
