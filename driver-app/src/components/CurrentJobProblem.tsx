import { StyleSheet } from "react-native";
import { useDriverLink } from "../navigation/driver-links";
import { Button } from "./Button";
import { Panel } from "./Panel";
import { AppText } from "./Text";

/** The website's `components/driver/current-job-problem.tsx`: two live jobs, under the page's title. */
export function CurrentJobProblem({
  message,
  onHelp = false,
}: {
  message: string;
  /** Help is where the button leads, so it has none there. */
  onHelp?: boolean;
}) {
  const openLink = useDriverLink();
  return (
    <Panel>
      <AppText role="alert">{message}</AppText>
      {onHelp ? null : (
        <Button
          title="Contact Terrax Media"
          accessibilityRole="link"
          onPress={() => openLink("/driver/help")}
          style={styles.button}
        />
      )}
    </Panel>
  );
}

const styles = StyleSheet.create({ button: { marginTop: 16 } });
