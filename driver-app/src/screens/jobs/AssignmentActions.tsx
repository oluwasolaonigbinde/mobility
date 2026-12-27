import { useState } from "react";
import { StyleSheet, View } from "react-native";
import {
  assignmentNextStep,
  DECLINE_OFFER,
  OFFER_INCOMPLETE,
  type AssignmentAction,
  type AssignmentStep,
  type DriverAssignmentStatus,
} from "@web/lib/driver/assignments";
import { Button } from "../../components/Button";
import { ConfirmationDialog } from "../../components/ConfirmationDialog";
import { FormMessage } from "../../components/FormMessage";
import { AppText } from "../../components/Text";
import { TextLink } from "../../components/TextLink";
import { runAssignmentAction } from "../../jobs/jobs-data";
import { useApiClients } from "../../runtime/hooks";
import { colors } from "../../theme/tokens";

/**
 * The website's `assignments/assignment-actions.tsx`: accept or decline an offer, or stop a
 * running job after a confirmation.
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
  /** False when the offer lacks its full terms; the server would refuse it. */
  canAccept?: boolean;
  /** The job changed: reload the page, as the website revalidates it. */
  onChanged: () => void;
}) {
  const { api } = useApiClients();
  /** The action under way: only its button says so, the other waits. */
  const [running, setRunning] = useState<AssignmentAction>();
  const [error, setError] = useState<string | undefined>();
  const [confirming, setConfirming] = useState(false);
  const step = assignmentNextStep(status, canAccept);
  if (!step && status !== "offered") return null;

  async function run(action: AssignmentAction) {
    setConfirming(false);
    setError(undefined);
    setRunning(action);
    const result = await runAssignmentAction(api, assignmentId, action);
    setRunning(undefined);
    if (result.error) setError(result.error);
    else onChanged();
  }
  const pending = running !== undefined;
  const label = (button: AssignmentStep) => (running === button.action ? button.pendingLabel : button.label);

  return (
    <View style={styles.wrap}>
      {!step ? (
        <AppText variant="small">{OFFER_INCOMPLETE}</AppText>
      ) : step.action === "deactivate" ? (
        <TextLink
          title={label(step)}
          role="button"
          disabled={pending}
          onPress={() => setConfirming(true)}
          style={styles.stop}
          textStyle={styles.stopText}
        />
      ) : (
        <Button title={label(step)} size="large" disabled={pending} onPress={() => void run(step.action)} />
      )}
      {status === "offered" ? (
        <Button
          title={label(DECLINE_OFFER)}
          variant="ghost"
          disabled={pending}
          onPress={() => void run("decline")}
          style={styles.decline}
        />
      ) : null}
      <FormMessage text={error} />
      <ConfirmationDialog
        open={confirming}
        onOpenChange={setConfirming}
        title={`Stop ${campaignName}?`}
        description="You stop earning from this job and can't record trips for it. Ask Terrax Media if you want it back."
        cancelLabel="Keep this job"
        confirmLabel="Stop job"
        onConfirm={() => void run("deactivate")}
        pending={pending}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { marginTop: 16, gap: 8 },
  stop: { alignSelf: "flex-start" },
  stopText: { color: colors.coral },
  decline: { width: "100%", minHeight: 44 },
});
