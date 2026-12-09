import { ActionDialog, DialogField } from "@/components/staff/action-dialog";
import { recordContactAction } from "./actions";
import type { Task } from "./sources";

const OUTCOMES = [
  { value: "reached", label: "Reached" },
  { value: "attempted", label: "No answer" },
  { value: "failed", label: "Couldn't reach" },
] as const;

/** What a call to the driver came to, in the words the dialog offers. */
export const outcomeWords = (value: string | null) =>
  OUTCOMES.find((item) => item.value === value)?.label ?? "Done";

/** A task still waiting for someone to call the driver. */
export const isOpenTask = (task: Task) => task.status === "open" && !task.completed_at;

/** Record how a call to the driver went. */
export function RecordOutcome({ task }: { task: Task }) {
  return (
    <ActionDialog
      label="Record outcome"
      variant="secondary"
      title={`Contact ${task.driver_name ?? "driver"}`}
      confirmLabel="Save"
      action={recordContactAction}
      hidden={{ task_id: task.id }}
    >
      <fieldset className="staff-fieldset">
        <legend>What happened</legend>
        {OUTCOMES.map((item) => (
          <label key={item.value} className="staff-check">
            <input type="radio" name="outcome" value={item.value} required />
            {item.label}
          </label>
        ))}
      </fieldset>
      <DialogField label="Note">
        <textarea name="note" required maxLength={2000} rows={3} />
      </DialogField>
    </ActionDialog>
  );
}
