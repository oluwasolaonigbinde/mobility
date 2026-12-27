import { useNavigation } from "@react-navigation/native";
import * as Clipboard from "expo-clipboard";
import { useCallback, useEffect, useState } from "react";
import { StyleSheet, View } from "react-native";
import { PHONE_CHECK_COPY } from "@web/lib/pwa/readiness-rows";
import { Button } from "../components/Button";
import { Panel } from "../components/Panel";
import { AppText } from "../components/Text";
import { TextLink } from "../components/TextLink";
import { READINESS } from "../engine/copy";
import { notificationsRow } from "../engine/sync-engine";
import { openBatterySettings, readPhoneReadiness, type PhoneReadiness } from "../tracking/phone-check";
import { colors } from "../theme/tokens";
import { APP_COPY } from "./app-copy";
import { Screen } from "./Screen";

interface Row {
  label: string;
  /** null: this phone can't tell. */
  ok: boolean | null;
  fix: string;
  /** Lines shown above the fix when the row is a "No" (each failed self-check). */
  details?: string[];
  /** The setup screen can fix it by asking for a permission. */
  setup?: boolean;
}

/** The native counterparts of the website's browser checks (contract P1). */
export function phoneRows(phone: PhoneReadiness): Row[] {
  return [
    {
      // WEB: readiness-rows.ts "Location is allowed".
      label: "Location is allowed",
      ok: phone.preciseLocation || phone.approximateOnly,
      fix: "Allow location for Cardvert in your phone settings, then check again.",
      setup: true,
    },
    { ...READINESS.preciseLocation, ok: phone.preciseLocation, setup: true },
    { ...notificationsRow(phone, true), setup: true },
    { label: APP_COPY.batteryLabel, ok: phone.batteryUnrestricted, fix: APP_COPY.batteryFix },
    batterySaverRow(phone.batterySaverOn),
    { ...READINESS.locationServices, ok: phone.locationServices },
    {
      label: APP_COPY.evidenceLabel,
      ok: phone.evidenceCheck,
      fix: APP_COPY.evidenceFix,
      details: (phone.selfChecks ?? []).filter((check) => !check.ok).map((check) => check.message),
    },
  ];
}

/** Battery Saver can pause location with the screen off; null when the phone can't tell. */
function batterySaverRow(on: boolean | null | undefined): Row {
  return {
    label: APP_COPY.batterySaverLabel,
    ok: on === true ? false : on === false ? true : null,
    fix: APP_COPY.batterySaverFix,
  };
}

const answer = (row: Row) => (row.ok === null ? APP_COPY.batteryUnknown : row.ok ? "Yes" : "No");

/**
 * The website's Phone check (`driver/(portal)/capabilities/phone-check.tsx`): the same
 * heading, yes/no rows with a fix under each "No" (those first), "Check again" and
 * "Copy result". The rows are what this phone can check without asking for anything.
 */
export function PhoneCheckScreen() {
  const navigation = useNavigation();
  const [phone, setPhone] = useState<PhoneReadiness | null>(null);
  const [busy, setBusy] = useState(false);
  const [copyNotice, setCopyNotice] = useState("");

  const check = useCallback(async () => {
    setBusy(true);
    try {
      setPhone(await readPhoneReadiness());
    } catch {
      setPhone(null);
    } finally {
      setBusy(false);
    }
  }, []);

  useEffect(() => {
    void check();
  }, [check]);

  const rows = phone ? phoneRows(phone) : null;

  async function copyResult(rows: Row[]) {
    try {
      const summary = rows.flatMap((row) => [
        `${row.label}: ${answer(row)}`,
        ...(row.ok === false ? (row.details ?? []).map((detail) => `- ${detail}`) : []),
      ]);
      await Clipboard.setStringAsync(["Cardvert phone settings check", ...summary].join("\n"));
      setCopyNotice(PHONE_CHECK_COPY.copied);
    } catch {
      setCopyNotice(PHONE_CHECK_COPY.failed);
    }
  }

  const setUp = rows?.some((row) => row.setup && row.ok === false) ?? false;
  const checkButton = (
    <Button
      title={busy ? "Checking…" : phone ? "Check again" : "Check this phone"}
      // What fixes the problem is the main button; checking again comes after it.
      variant={setUp ? "ghost" : "primary"}
      disabled={busy}
      onPress={() => void check()}
    />
  );

  return (
    <Screen>
      <View>
        <AppText variant="h1">Phone settings check</AppText>
        <AppText variant="muted" style={styles.intro}>
          {APP_COPY.phoneCheckIntro}
        </AppText>
      </View>

      {setUp ? (
        <View style={styles.buttons}>
          <Button title={APP_COPY.setUpTracking} onPress={() => navigation.navigate("TrackingSetup")} />
          {checkButton}
        </View>
      ) : (
        checkButton
      )}

      {rows ? (
        <Panel style={styles.rows}>
          <View role="list" accessibilityLabel="Phone settings check results">
            {[...rows]
              .sort((a, b) => Number(a.ok !== false) - Number(b.ok !== false))
              .map((row, index) => (
                <View key={row.label} role="listitem" style={[styles.row, index ? styles.divider : null]}>
                  <View style={styles.rowHead}>
                    <AppText variant="label" style={styles.flex}>
                      {row.label}
                    </AppText>
                    <AppText
                      variant="small"
                      style={{ color: row.ok ? colors.green : row.ok === null ? colors.muted : colors.coral }}
                    >
                      {answer(row)}
                    </AppText>
                  </View>
                  {row.ok === false
                    ? [...(row.details ?? []), row.fix].map((line) => (
                        <AppText key={line} variant="muted" style={styles.fix}>
                          {line}
                        </AppText>
                      ))
                    : null}
                </View>
              ))}
          </View>
        </Panel>
      ) : null}

      {phone?.batteryUnrestricted === false || phone?.batterySaverOn === true ? (
        <Button title={APP_COPY.setupBattery} variant="ghost" onPress={() => void openBatterySettings()} />
      ) : null}

      {rows ? (
        <View>
          <TextLink
            title={PHONE_CHECK_COPY.button}
            role="button"
            onPress={() => void copyResult(rows)}
            style={styles.copy}
          />
          <AppText role="status" accessibilityLiveRegion="polite" variant="muted">
            {copyNotice}
          </AppText>
        </View>
      ) : null}
    </Screen>
  );
}

const styles = StyleSheet.create({
  intro: { marginTop: 8, lineHeight: 24 },
  buttons: { gap: 12 },
  rows: { padding: 0, overflow: "hidden" },
  row: { paddingHorizontal: 20, paddingVertical: 14 },
  divider: { borderTopWidth: 1, borderTopColor: colors.edge },
  rowHead: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12 },
  flex: { flex: 1 },
  fix: { marginTop: 4 },
  copy: { alignSelf: "flex-start" },
});
