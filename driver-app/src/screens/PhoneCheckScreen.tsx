import { useNavigation } from "@react-navigation/native";
import * as Clipboard from "expo-clipboard";
import { useCallback, useEffect, useState } from "react";
import { StyleSheet, View } from "react-native";
import { Button } from "../components/Button";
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
 * heading, yes/no rows with a fix under each "No", "Check again" and "Copy for
 * support". The rows are what this phone can check without asking for anything.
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

  async function copyForSupport() {
    try {
      const summary = (rows ?? []).flatMap((row) => [
        `${row.label}: ${answer(row)}`,
        ...(row.ok === false ? (row.details ?? []).map((detail) => `- ${detail}`) : []),
      ]);
      await Clipboard.setStringAsync(["Cardvert phone settings check", ...summary].join("\n"));
      setCopyNotice("Copied. Paste it into your message to support.");
    } catch {
      setCopyNotice("Couldn't copy on this phone. Ask support how to send the check result.");
    }
  }

  return (
    <Screen>
      <View>
        <AppText variant="h1">Phone settings check</AppText>
        <AppText variant="muted" style={styles.intro}>
          {APP_COPY.phoneCheckIntro}
        </AppText>
      </View>

      <Button
        title={busy ? "Checking…" : phone ? "Check again" : "Check this phone"}
        disabled={busy}
        onPress={() => void check()}
      />

      <View accessibilityLabel="Phone settings check results" style={styles.rows}>
        {(rows ?? phoneRows(UNCHECKED)).map((row) => (
          <View key={row.label} style={styles.row}>
            <View style={styles.rowHead}>
              <AppText variant="label" style={styles.flex}>
                {row.label}
              </AppText>
              <AppText
                variant="small"
                style={{ color: !rows ? colors.muted : row.ok ? colors.green : row.ok === null ? colors.muted : colors.coral }}
              >
                {rows ? answer(row) : "Not checked yet"}
              </AppText>
            </View>
            {rows && row.ok === false
              ? [...(row.details ?? []), row.fix].map((line) => (
                  <AppText key={line} style={styles.fix}>
                    {line}
                  </AppText>
                ))
              : null}
          </View>
        ))}
      </View>

      {rows?.some((row) => row.setup && row.ok === false) ? (
        <Button title={APP_COPY.setUpTracking} variant="ghost" onPress={() => navigation.navigate("TrackingSetup")} />
      ) : null}
      {phone?.batteryUnrestricted === false || phone?.batterySaverOn === true ? (
        <Button title={APP_COPY.setupBattery} variant="ghost" onPress={() => void openBatterySettings()} />
      ) : null}

      <View>
        <TextLink
          title="Copy for support"
          role="button"
          onPress={() => void copyForSupport()}
          textStyle={styles.underline}
        />
        <AppText role="status" accessibilityLiveRegion="polite" style={styles.notice}>
          {copyNotice}
        </AppText>
      </View>
    </Screen>
  );
}

/** Placeholder rows before the first check, so the labels show straight away. */
const UNCHECKED: PhoneReadiness = {
  preciseLocation: false,
  approximateOnly: false,
  notifications: false,
  locationServices: false,
  batteryUnrestricted: false,
  evidenceCheck: false,
};

const styles = StyleSheet.create({
  intro: { marginTop: 8, lineHeight: 24 },
  rows: { gap: 8 },
  row: { borderWidth: 1, borderColor: colors.edge, borderRadius: 4, padding: 12 },
  rowHead: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12 },
  flex: { flex: 1 },
  fix: { marginTop: 4, fontSize: 12, lineHeight: 20, color: colors.muted },
  underline: { textDecorationLine: "underline" },
  notice: { marginTop: 4, fontSize: 12, lineHeight: 16, color: colors.muted },
});
