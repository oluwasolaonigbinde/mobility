import { useState } from "react";
import { StyleSheet, View } from "react-native";
import {
  assignmentNextStep,
  type AssignmentAction,
  type DriverAssignmentStatus,
} from "@web/lib/driver/assignments";
import { Button } from "../../components/Button";
import { ConfirmationDialog } from "../../components/ConfirmationDialog";
import { Disclosure } from "../../components/Disclosure";
import { AppText } from "../../components/Text";
import { runAssignmentAction } from "../../jobs/jobs-data";
import { useApiClients } from "../../runtime/hooks";
import { colors, text } from "../../theme/tokens";

/**
 * The website's `assignments/assignment-actions.tsx`: one primary next step per status
 * (accept an offer, or stop a running job behind "More" and a confirmation), Decline
 * for offers, and the waiting line for accepted jobs.
 */
export function AssignmentActions({
  assignmentId,
  campaignName,
  status,
  canAccept = true,
  onChanged,
}: {
  assignmentId: string;
  campaignName: string;
  status: DriverAssignmentStatus;
  /** False when the offer lacks complete frozen pay terms; the server would refuse it. */
  canAccept?: boolean;
  /** The job changed: reload the page, as the website revalidates it. */
  onChanged: () => void;
}) {
  const { api } = useApiClients();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | undefined>();
  const [confirming, setConfirming] = useState(false);
  const step = assignmentNextStep(status, canAccept);
  if (!step && status === "accepted") {
    return <AppText style={styles.waiting}>Waiting for Terrax Media to start this job.</AppText>;
  }
  const blockedOffer = status === "offered" && !canAccept;
  if (!step && !blockedOffer) return null;

  async function perform(action: AssignmentAction) {
    setError(undefined);
    setPending(true);
    const result = await runAssignmentAction(api, assignmentId, action);
    setPending(false);
    if (result.error) setError(result.error);
    else onChanged();
  }

  function run(confirmed = false) {
    if (step!.action === "deactivate" && !confirmed) {
      setConfirming(true);
      return;
    }
    setConfirming(false);
    void perform(step!.action);
  }

  let primary = null;
  if (step) {
    const button = (
      <Button
        title={pending ? "Working…" : step.label}
        variant={step.variant}
        size={step.action === "deactivate" ? "default" : "large"}
        disabled={pending}
        onPress={() => run()}
        style={step.action === "deactivate" ? styles.stop : undefined}
      />
    );
    primary = step.action === "deactivate" ? <Disclosure summary="More">{button}</Disclosure> : button;
  } else {
    primary = <AppText style={styles.note}>This offer can&apos;t be accepted because its pay terms are incomplete.</AppText>;
  }

  return (
    <View style={styles.wrap}>
      {primary}
      {status === "offered" ? (
        <Button
          title={pending ? "Working…" : "Decline offer"}
          variant="ghost"
          disabled={pending}
          onPress={() => void perform("decline")}
          style={styles.decline}
        />
      ) : null}
      {error ? (
        <AppText role="alert" style={styles.error}>
          {error}
        </AppText>
      ) : null}
      <ConfirmationDialog
        open={confirming}
        onOpenChange={setConfirming}
        title={`Stop ${campaignName}?`}
        description="You stop earning from this job and can't record trips for it. Ask Terrax Media if you want it back."
        cancelLabel="Keep this job"
        confirmLabel="Stop job"
        onConfirm={() => run(true)}
        pending={pending}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { marginTop: 16, gap: 8 },
  waiting: { ...text.xs, marginTop: 16, textAlign: "center", color: colors.muted },
  note: { ...text.xs, color: colors.muted },
  stop: { width: "100%", minHeight: 44 },
  decline: { width: "100%", minHeight: 44 },
  error: { ...text.xs, color: colors.coral },
});
