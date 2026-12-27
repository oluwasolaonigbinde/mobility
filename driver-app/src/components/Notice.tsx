import { StyleSheet, View } from "react-native";
import { Button } from "./Button";
import { Panel } from "./Panel";
import { text } from "../theme/tokens";
import { AppText } from "./Text";

/** The website's `components/driver/data-unavailable.tsx`. */
export function Notice({
  title,
  detail,
  onRetry,
}: {
  title: string;
  detail?: string;
  onRetry?: () => void;
}) {
  return (
    <Panel>
      {/* One alert for the words; the retry button stays its own control. */}
      <View accessible role="alert">
        <AppText variant="h2" style={text.lg}>
          {title}
        </AppText>
        {detail ? (
          <AppText variant="muted" style={styles.detail}>
            {detail}
          </AppText>
        ) : null}
      </View>
      {onRetry ? (
        <Button title="Try again" variant="ghost" onPress={onRetry} style={styles.retry} />
      ) : null}
    </Panel>
  );
}

const styles = StyleSheet.create({
  detail: { marginTop: 4, lineHeight: 24 },
  retry: { marginTop: 16, alignSelf: "flex-start" },
});
