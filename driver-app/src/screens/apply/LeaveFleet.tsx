import { useState } from "react";
import { StyleSheet, View } from "react-native";
import { leaveFleetQuestion } from "@web/lib/apply/application-rules";
import { leaveFleet } from "../../apply/apply-data";
import { ConfirmationDialog } from "../../components/ConfirmationDialog";
import { AppText } from "../../components/Text";
import { TextLink } from "../../components/TextLink";
import { useApiClients } from "../../runtime/hooks";
import { colors, text } from "../../theme/tokens";

/** The website's `app/apply/leave-fleet.tsx`. */
export function LeaveFleet({
  accessToken,
  fleetName,
  onLeft,
}: {
  accessToken: string;
  fleetName: string;
  onLeft: () => void;
}) {
  const { publicApi } = useApiClients();
  const [asking, setAsking] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();
  async function leave() {
    if (pending) return;
    setPending(true);
    setError(undefined);
    try {
      await leaveFleet(publicApi, accessToken);
      onLeft();
    } catch (caught) {
      setError((caught as Error).message);
      setPending(false);
      setAsking(false);
    }
  }
  return (
    <View>
      <TextLink
        role="button"
        title={`I don’t drive for ${fleetName}`}
        onPress={() => setAsking(true)}
      />
      <AppText variant="muted">Then you’re paid yourself, and we’ll ask for your bank details.</AppText>
      {error ? (
        <AppText role="alert" style={styles.error}>
          {error}
        </AppText>
      ) : null}
      <ConfirmationDialog
        {...leaveFleetQuestion(fleetName)}
        open={asking}
        onOpenChange={setAsking}
        onConfirm={() => void leave()}
        pending={pending}
      />
    </View>
  );
}

const styles = StyleSheet.create({ error: { ...text.sm, color: colors.coral, marginTop: 8 } });
