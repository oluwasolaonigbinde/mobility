import { ActionDialog, DialogField } from "@/components/staff/action-dialog";
import { cancelJobAction } from "./actions";

/**
 * Ending one job: an offer not yet accepted is withdrawn; a car on an accepted or running
 * job is removed from the campaign (the job is cancelled). Both go through the same server
 * call, which needs a reason. Pass only what the page doesn't already say (no campaign name on
 * the campaign's own page).
 */
export function JobCancelDialog({
  job,
}: {
  job: {
    id: string;
    status: string;
    driver?: string | null;
    plate?: string | null;
    campaign?: string | null;
  };
}) {
  const offered = job.status === "offered";
  const about = [job.driver, job.plate, job.campaign && `on ${job.campaign}`]
    .filter(Boolean)
    .join(", ");
  return (
    <ActionDialog
      label={offered ? "Withdraw offer" : "Remove from campaign"}
      variant="link"
      title={offered ? "Withdraw this offer?" : "Remove this car from the campaign?"}
      description={about ? `${about}.` : undefined}
      confirmLabel={offered ? "Withdraw offer" : "Remove from campaign"}
      tone="danger"
      action={cancelJobAction}
      hidden={{ assignment_id: job.id, intent: offered ? "withdraw" : "cancel" }}
    >
      <DialogField label="Reason">
        <textarea name="reason" required maxLength={1000} rows={offered ? 2 : 3} />
      </DialogField>
    </ActionDialog>
  );
}
