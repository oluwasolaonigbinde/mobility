import { useNavigation } from "@react-navigation/native";
import { useEffect, useState } from "react";
import { StyleSheet, View } from "react-native";
import type { DriverTrackerAssignment } from "@web/lib/driver/campaign-journey";
import { trackingPresentation } from "@web/lib/trips/tracking-presentation";
import { Button } from "../components/Button";
import { Message } from "../components/Message";
import { Panel } from "../components/Panel";
import { AppText } from "../components/Text";
import { TextLink } from "../components/TextLink";
import {
  ANOTHER_DEVICE,
  JOB_STOPPED,
  READINESS,
  REJECTION_LABELS,
  RESUME_ACTION,
  START_BLOCKED,
} from "../engine/copy";
import type { EngineState } from "../engine/sync-engine";
import { useDriverLink } from "../navigation/driver-links";
import { useTrip } from "../runtime/hooks";
import { colors, fonts, text } from "../theme/tokens";
import { APP_COPY, FAULT_LINES } from "./app-copy";

/** The shared presentation's tones, as native colours (its class names are web-only). */
const TONE_COLOR: Readonly<Record<string, string>> = {
  "text-green": colors.green,
  "text-amber": colors.amber,
  "text-cyan": colors.cyan,
  "text-coral": colors.coral,
};

/** Rows the setup screen can fix (all but "You're signed in"). */
const SETUP_LABELS: ReadonlySet<string> = new Set([
  READINESS.preciseLocation.label,
  READINESS.notifications.label,
  READINESS.locationServices.label,
]);

/**
 * The web tracker's health, from what the native recorder reports now. `faults` is not
 * read here: it is the trip's record of what was lost earlier, and stays for the whole
 * trip, also once fixes are being saved again (the lines below the panel say it).
 */
function health(state: EngineState): "active" | "degraded" | "stopped" {
  if (state.capture === "stopped" || state.captureStop) return "stopped";
  return state.capture === "running" ? "active" : "degraded";
}

function presentation(state: EngineState, hasEvidenceIssue: boolean) {
  const shared = trackingPresentation({
    authorityUncertain: state.authorityUncertain,
    bufferedCount: state.bufferedCount,
    error: state.error,
    health: health(state),
    hasEvidenceIssue,
    isSending: state.isSending,
    online: state.online,
    queueHealthy: state.storageReady === true,
    session: state.sessionUsable ? "valid" : "unavailable",
    syncedCount: state.syncedCount,
    waitingForGps: state.gps === "unavailable",
  });
  // The shared wording says the website must stay open on screen; the app doesn't.
  if (shared.label === "Tracking") return { ...shared, detail: APP_COPY.trackingDetail };
  if (shared.label === "Sent") return { ...shared, detail: APP_COPY.sentDetail };
  return shared;
}

function useMinuteClock(): number {
  const [clock, setClock] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setClock(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return clock;
}

/**
 * The website's TripTracker (track/trip-tracker.tsx) drawn natively from the trip
 * engine's state: the same Start, live trip, End, health panel, notices and errors.
 * The app adds Resume, the inline End confirmation (the web uses the browser's
 * confirm box), mid-trip faults, a way to the tracking setup when Start is refused
 * for a permission, and the line for a trip that is being recorded on another device
 * (which has no End here).
 */
export function TripTracker({
  assignment,
  startUnavailableMessage,
  pausedCampaignName,
  compact = false,
}: {
  assignment: DriverTrackerAssignment | null;
  startUnavailableMessage?: string;
  pausedCampaignName?: string;
  compact?: boolean;
}) {
  const navigation = useNavigation();
  const openLink = useDriverLink();
  const trip = useTrip();
  const clock = useMinuteClock();
  const state = trip.state;
  const current = state?.trip ?? null;

  const notices = state?.notices.length ? (
    <View style={styles.stack}>
      {state.notices.map((notice) => (
        <Message key={notice.id} tone="plain" text={notice.text}>
          <TextLink
            title={APP_COPY.noticeDismiss}
            role="button"
            onPress={() => void trip.dismissNotice(notice.id)}
            textStyle={styles.dismiss}
          />
        </Message>
      ))}
    </View>
  ) : null;

  if (!assignment && !current) {
    return (
      <View style={styles.stack}>
        {notices}
        <Panel style={styles.empty}>
          <AppText variant="label" style={styles.centered}>
            {pausedCampaignName ? `${pausedCampaignName} can't start yet` : "No job yet"}
          </AppText>
          <AppText style={[styles.xs, styles.mutedText, styles.centered, styles.gap1]}>
            {startUnavailableMessage ??
              "Accept an offer and wait for Terrax Media to start it — then your trips earn."}
          </AppText>
        </Panel>
      </View>
    );
  }

  const busy = state?.busy ?? false;
  const storageReady = state?.storageReady ?? null;
  const error = state?.error;
  const blockers = state?.blockers ?? [];

  let body;
  if (current && state) {
    const hasEvidenceIssue =
      state.deadLetterCount > 0 || state.rejectedSampleCount > 0 || state.quarantinedSampleCount > 0;
    const shown = presentation(state, hasEvidenceIssue);
    const tone = TONE_COLOR[shown.tone] ?? colors.ink;
    const simple =
      health(state) === "active" &&
      state.faults.length === 0 &&
      !error &&
      !hasEvidenceIssue &&
      !state.authorityUncertain &&
      state.gps !== "unavailable";
    // Another device records this trip, so it is ended there: no End is offered here.
    const elsewhere = state.captureStop === "another_device" || state.startedElsewhere;
    const stopLine =
      state.captureStop === "job_stopped" ? JOB_STOPPED : elsewhere ? ANOTHER_DEVICE : null;
    const canResume =
      state.capture === "needs_resume" &&
      !state.captureStop &&
      !state.startedElsewhere &&
      !state.authorityUncertain &&
      !state.endConfirmation;
    body = (
      <>
        {!compact ? (
          <AppText style={styles.campaign}>{assignment?.campaignName ?? "Current trip"}</AppText>
        ) : null}
        <Panel style={styles.live} accessibilityLabel="Live trip">
          <View style={styles.cell}>
            <AppText style={[styles.xs, styles.mutedText]}>Time</AppText>
            <AppText style={styles.mono}>
              {current.startedAt
                ? `${Math.floor(Math.max(0, clock - Date.parse(current.startedAt)) / 60000)} min`
                : "—"}
            </AppText>
          </View>
          <View style={styles.cell}>
            <AppText style={[styles.xs, styles.mutedText]}>Miles recorded</AppText>
            <AppText style={styles.mono}>
              {state.recordedMiles === null ? "—" : state.recordedMiles.toFixed(1)}
            </AppText>
          </View>
          <View style={styles.cell}>
            <AppText style={[styles.xs, styles.mutedText]}>Today’s earnings</AppText>
            <AppText variant="small">Being checked</AppText>
          </View>
        </Panel>

        {canResume ? (
          <Button
            title={busy ? "Checking…" : RESUME_ACTION}
            size="large"
            disabled={busy || storageReady !== true}
            onPress={() => void trip.resume()}
          />
        ) : null}

        {state.endConfirmation ? (
          <Panel style={styles.confirm}>
            <AppText role="alert" variant="small">
              {state.endConfirmation.message}
            </AppText>
            <Button
              title="End trip"
              variant="danger"
              size="large"
              disabled={busy}
              onPress={() => void trip.confirmEnd()}
            />
            <Button
              title={APP_COPY.endCancel}
              variant="ghost"
              disabled={busy}
              onPress={() => void trip.cancelEnd()}
            />
          </Panel>
        ) : elsewhere ? null : (
          <Button
            title={
              busy
                ? state.authorityUncertain
                  ? "Checking…"
                  : "Ending…"
                : state.authorityUncertain
                  ? "Check trip status"
                  : "End trip"
            }
            variant="danger"
            size="large"
            disabled={
              busy ||
              (!state.serverTripVerified && !state.authorityUncertain) ||
              storageReady !== true
            }
            onPress={() => void trip.requestEnd()}
          />
        )}

        {simple ? (
          <AppText testID="tracking-health" variant="small" style={{ color: tone }}>
            {shown.label}
          </AppText>
        ) : (
          <Panel style={[styles.health, shown.tone === "text-green" ? styles.healthGreen : null]}>
            <View style={styles.healthLabel}>
              <View style={[styles.dot, { backgroundColor: tone }]} />
              <AppText testID="tracking-health" variant="micro" style={{ color: tone }}>
                {shown.label}
              </AppText>
            </View>
            <AppText variant="muted" style={styles.detail}>
              {shown.detail}
            </AppText>
            <View style={styles.locationRow}>
              <View style={styles.flex}>
                <AppText variant="micro" style={styles.faint}>
                  Location
                </AppText>
                <AppText variant="small">
                  {state.gps === "granted" && state.lastFixAccuracyM !== null
                    ? `Accurate to about ${Math.round(state.lastFixAccuracyM)} m`
                    : state.gps === "denied"
                      ? "Permission denied"
                      : state.gps === "unavailable"
                        ? "Unavailable"
                        : "Waiting…"}
                </AppText>
              </View>
              <TextLink
                title="Phone settings check →"
                onPress={() => navigation.navigate("PhoneCheck")}
                textStyle={[styles.faint, styles.micro]}
              />
            </View>
            {hasEvidenceIssue ? (
              <Message tone="error" text="Some saved trip updates need attention.">
                {state.rejectionCodes.length > 0 ? (
                  <AppText style={[styles.xs, styles.mutedText]}>
                    {state.rejectionCodes
                      .map((code) => REJECTION_LABELS[code] ?? "A GPS update was not accepted")
                      .join("; ")}
                  </AppText>
                ) : null}
              </Message>
            ) : null}
          </Panel>
        )}

        {stopLine && stopLine !== error ? <Message tone="error" text={stopLine} /> : null}
        {state.faults.map((fault) => (
          <Message key={fault} tone="error" text={FAULT_LINES[fault]} />
        ))}
      </>
    );
  } else {
    const startUncertain = state?.startUncertain ?? false;
    body = (
      <>
        {!compact ? (
          <AppText style={styles.campaign}>
            {assignment?.campaignName} · {assignment?.plateNumber}
          </AppText>
        ) : null}
        <Button
          title={
            busy
              ? startUncertain
                ? "Checking…"
                : "Starting…"
              : storageReady === null
                ? "Preparing…"
                : startUncertain
                  ? "Check trip status"
                  : "Start trip"
          }
          size="large"
          disabled={busy || storageReady !== true || !assignment}
          onPress={() => {
            if (assignment) void trip.start(assignment.id);
          }}
        />
        {!compact ? (
          <AppText style={[styles.xs, styles.faint, styles.centered]}>{APP_COPY.startHint}</AppText>
        ) : null}
      </>
    );
  }

  const needsSetup = error === START_BLOCKED && blockers.some((row) => SETUP_LABELS.has(row.label));

  return (
    <View style={styles.stack}>
      {body}
      {notices}
      {error ? (
        <Message tone="error" text={error}>
          {error === START_BLOCKED && blockers.length ? (
            <View style={styles.blockers}>
              {blockers.map((row) => (
                <View key={row.label}>
                  <AppText variant="label">{row.label}: not yet</AppText>
                  <AppText style={[styles.xs, styles.mutedText]}>{row.fix}</AppText>
                </View>
              ))}
            </View>
          ) : null}
          {needsSetup ? (
            <Button title={APP_COPY.setUpTracking} variant="ghost" onPress={() => navigation.navigate("TrackingSetup")} />
          ) : null}
          {!current && error.includes("Jobs") ? (
            <TextLink
              title="Open Jobs"
              onPress={() => openLink("/driver/assignments")}
              textStyle={styles.underline}
            />
          ) : null}
        </Message>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  stack: { gap: 16 },
  empty: { padding: 24 },
  centered: { textAlign: "center" },
  gap1: { marginTop: 4 },
  xs: { ...text.xs, fontFamily: fonts.sans },
  micro: { fontSize: 13, lineHeight: 18 },
  mutedText: { color: colors.muted },
  faint: { color: colors.faint },
  campaign: { ...text.base, fontFamily: fonts.sansMedium },
  live: { flexDirection: "row", flexWrap: "wrap", gap: 12, padding: 16 },
  cell: { flexGrow: 1, flexBasis: 90 },
  mono: { ...text.base, fontFamily: "monospace", color: colors.ink },
  confirm: { gap: 12 },
  health: { padding: 20 },
  healthGreen: { borderColor: "rgba(37, 111, 26, 0.4)" },
  healthLabel: { flexDirection: "row", alignItems: "center", gap: 6 },
  dot: { width: 6, height: 6, borderRadius: 3 },
  detail: { marginTop: 8, lineHeight: 24 },
  locationRow: { marginTop: 16, flexDirection: "row", alignItems: "flex-end", justifyContent: "space-between", gap: 16 },
  flex: { flex: 1 },
  blockers: { gap: 8 },
  dismiss: { color: colors.ink },
  underline: { color: colors.ink, textDecorationLine: "underline" },
});
