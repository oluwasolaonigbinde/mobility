import { useState } from "react";
import { StyleSheet, View } from "react-native";
import { leaveFleet } from "../../apply/apply-data";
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
    }
  }
  return (
    <View>
      <TextLink
        role="button"
        title={pending ? "Saving…" : `I don’t drive for ${fleetName}`}
        onPress={() => void leave()}
      />
      <AppText variant="muted">Then you’re paid yourself, and we’ll ask for your bank details.</AppText>
      {error ? (
        <AppText role="alert" style={styles.error}>
          {error}
        </AppText>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({ error: { ...text.sm, color: colors.coral, marginTop: 8 } });
