import { useState } from "react";
import { StyleSheet, View, type StyleProp, type ViewStyle } from "react-native";
import { JOB_ENDED, type JobExtensionView } from "@web/lib/driver/assignments";
import { Button } from "../../components/Button";
import { ConfirmationDialog } from "../../components/ConfirmationDialog";
import { FormMessage } from "../../components/FormMessage";
import { AppText } from "../../components/Text";
import { stopJob } from "../../jobs/jobs-data";
import { useApiClients } from "../../runtime/hooks";
import { colors, text } from "../../theme/tokens";

/**
 * The website's `components/driver/job-extension.tsx`, on Home and the job card: the
 * job's later end, and the earlier date it can still stop on.
 */
export function JobExtension({
  view,
  onChanged,
  style,
}: {
  view: JobExtensionView | null;
  style?: StyleProp<ViewStyle>;
  /** The job, or the date it can stop on, may have changed: read it again. */
  onChanged: () => void;
}) {
  const { api } = useApiClients();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | undefined>();
  const [stopped, setStopped] = useState(false);
  const [confirming, setConfirming] = useState(false);
  // The answer stays on screen when the job it read again has nothing left to stop.
  if (!view && !error && !stopped) return null;
  const stop = view?.stop;

  async function confirm(jobId: string, stopsAt: string | null) {
    setConfirming(false);
    setError(undefined);
    setPending(true);
    const result = await stopJob(api, jobId, stopsAt);
    setPending(false);
    setError(result.error);
    setStopped(!result.error && stopsAt === null);
    onChanged();
  }

  return (
    <View style={[styles.box, style]}>
      {view ? (
        <AppText variant="small" style={styles.message}>
          {view.message}
        </AppText>
      ) : stopped ? (
        <AppText role="status" variant="small" style={styles.message}>
          {JOB_ENDED}
        </AppText>
      ) : null}
      {stop ? (
        <>
          <Button
            title={pending ? "Stopping…" : stop.button}
            variant="ghost"
            disabled={pending}
            onPress={() => setConfirming(true)}
            style={styles.stop}
          />
          <AppText style={styles.until}>{stop.until}</AppText>
          <ConfirmationDialog
            open={confirming}
            onOpenChange={setConfirming}
            title={`${stop.label}?`}
            description={stop.confirm}
            cancelLabel="Keep this job"
            confirmLabel={stop.label}
            onConfirm={() => void confirm(view.jobId, stop.stopsAt)}
            pending={pending}
          />
        </>
      ) : null}
      {error ? (
        <View style={styles.error}>
          <FormMessage text={error} />
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  box: {
    borderTopWidth: 1,
    borderBottomWidth: 1,
    borderColor: colors.edge,
    paddingVertical: 16,
  },
  message: { lineHeight: 24 },
  stop: { width: "100%", minHeight: 44, marginTop: 12 },
  until: { ...text.sm, marginTop: 8, color: colors.muted },
  error: { marginTop: 8 },
});
