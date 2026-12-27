import { useEffect, useState } from "react";
import { StyleSheet, View } from "react-native";
import { Button } from "../components/Button";
import { Message } from "../components/Message";
import { Panel } from "../components/Panel";
import { AppText } from "../components/Text";
import { READINESS } from "../engine/copy";
import { notificationsRow, type CaptureReadiness } from "../engine/sync-engine";
import { requestTrackingPermissions } from "../tracking/capture";
import {
  openAppSettings,
  openBatterySettings,
  readPhoneReadiness,
  type PhoneReadiness,
} from "../tracking/phone-check";
import { colors } from "../theme/tokens";
import { APP_COPY } from "./app-copy";
import { Screen } from "./Screen";

/** The rows Start needs from the phone, in the Track screen's own wording. */
export function setupRows(readiness: CaptureReadiness) {
  return [
    { ...READINESS.preciseLocation, ok: readiness.preciseLocation },
    notificationsRow(readiness, true),
    { ...READINESS.locationServices, ok: readiness.locationServices },
  ];
}

/**
 * App only: one short screen that asks for the two permissions tracking needs,
 * location "While using the app" and notifications (contract P6, §11 item 11), and
 * points to the battery settings that many phones use to stop background apps.
 */
export function TrackingSetupScreen() {
  const [readiness, setReadiness] = useState<CaptureReadiness | null>(null);
  const [busy, setBusy] = useState(false);
  // Battery Saver and the on-phone self-checks, read without asking for anything.
  const [phone, setPhone] = useState<PhoneReadiness | null>(null);

  useEffect(() => {
    let live = true;
    readPhoneReadiness().then(
      (next) => live && setPhone(next),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, []);

  async function allow() {
    setBusy(true);
    try {
      setReadiness(await requestTrackingPermissions());
    } catch {
      setReadiness(null);
    } finally {
      setBusy(false);
    }
  }

  const rows = readiness ? setupRows(readiness) : [];
  const ready = rows.length > 0 && rows.every((row) => row.ok);
  const saverOn = phone?.batterySaverOn === true;
  const failedChecks = (phone?.selfChecks ?? []).filter((check) => !check.ok);

  return (
    <Screen>
      <AppText variant="h1">{APP_COPY.setupTitle}</AppText>
      <AppText variant="muted" style={styles.intro}>
        {APP_COPY.setupIntro}
      </AppText>
      <Panel style={styles.panel}>
        <AppText variant="small">{APP_COPY.setupLocationHint}</AppText>
        <Button
          title={busy ? "Checking…" : readiness ? APP_COPY.setupAllowAgain : APP_COPY.setupAllow}
          size="large"
          disabled={busy}
          onPress={() => void allow()}
        />
        {ready ? <Message tone="success" text={APP_COPY.setupDone} /> : null}
        {rows.length && !ready ? (
          <View accessibilityLabel="Tracking setup results" style={styles.rows}>
            {rows.map((row, index) => (
              <View key={row.label} style={[styles.row, index > 0 ? styles.divider : null]}>
                <View style={styles.rowHead}>
                  <AppText variant="label" style={styles.flex}>
                    {row.label}
                  </AppText>
                  <AppText variant="small" style={{ color: row.ok ? colors.green : colors.coral }}>
                    {row.ok ? "Yes" : "No"}
                  </AppText>
                </View>
                {!row.ok ? <AppText style={styles.fix}>{row.fix}</AppText> : null}
              </View>
            ))}
          </View>
        ) : null}
        {rows.length && !ready ? (
          <Button title={APP_COPY.setupSettings} variant="ghost" onPress={() => void openAppSettings()} />
        ) : null}
      </Panel>
      <Panel style={styles.panel}>
        <AppText variant="h3">{APP_COPY.setupBatteryTitle}</AppText>
        <AppText variant="muted">{APP_COPY.setupBatteryDetail}</AppText>
        {saverOn ? <Message tone="error" text={APP_COPY.batterySaverFix} /> : null}
        <Button title={APP_COPY.setupBattery} variant="ghost" onPress={() => void openBatterySettings()} />
      </Panel>
      {failedChecks.length ? (
        <Panel style={styles.panel}>
          <AppText variant="h3">{APP_COPY.evidenceLabel}</AppText>
          {failedChecks.map((check) => (
            <Message key={check.id} tone="error" text={check.message} />
          ))}
          <AppText variant="muted">{APP_COPY.evidenceFix}</AppText>
        </Panel>
      ) : null}
    </Screen>
  );
}

const styles = StyleSheet.create({
  intro: { lineHeight: 24 },
  panel: { gap: 16 },
  rows: { borderTopWidth: 1, borderBottomWidth: 1, borderColor: colors.edge },
  row: { paddingVertical: 12 },
  divider: { borderTopWidth: 1, borderTopColor: colors.edge },
  rowHead: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12 },
  flex: { flex: 1 },
  fix: { marginTop: 4, fontSize: 12, lineHeight: 20, color: colors.muted },
});
