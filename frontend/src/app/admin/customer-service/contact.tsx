import { ActionDialog, DialogField } from "@/components/staff/action-dialog";
import { InfoDialog } from "@/components/staff/info-dialog";
import { Facts } from "@/components/staff/review-layout";
import { shortDay } from "@/lib/staff/format";
import { recordContactAction } from "./actions";
import { contactPurpose } from "./query";
import type { Task } from "./sources";

const OUTCOMES = [
  { value: "reached", label: "Reached" },
  { value: "attempted", label: "No answer" },
  { value: "failed", label: "Couldn't reach" },
] as const;

/** What a call to the driver came to, in the words the dialog offers. */
export const outcomeWords = (value: string | null) =>
  OUTCOMES.find((item) => item.value === value)?.label ?? "Done";

/**
 * View on a driver contact: who, the masked number and why. Still to be called, it then asks
 * (with the right to record) what happened; finished, it shows the recorded outcome and when,
 * read only. Without the right, or once finished, it is the facts and Close.
 */
export function ContactView({
  task,
  canRecord,
  finished = false,
}: {
  task: Task;
  canRecord: boolean;
  finished?: boolean;
}) {
  const name = task.driver_name ?? "driver";
  const label = (
    <>
      View <span className="sr-only">{name}</span>
    </>
  );
  const title = `Contact ${name}`;
  const facts = (
    <Facts
      narrow
      items={[
        { label: "Driver", value: task.driver_name },
        {
          label: "Phone",
          // The full number, only for staff who may record the call (the server decides).
          private: Boolean(task.phone),
          value: task.phone ? (
            <a className="staff-num staff-link" href={`tel:${task.phone}`}>
              {task.phone}
            </a>
          ) : (
            <span className="staff-num">{task.masked_phone}</span>
          ),
        },
        { label: "Why", value: contactPurpose(task.purpose) },
        ...(finished
          ? [
              { label: "Outcome", value: outcomeWords(task.completion_outcome) },
              { label: "Recorded", value: shortDay(task.completed_at) },
            ]
          : []),
      ]}
    />
  );
  if (!canRecord || finished)
    return (
      <InfoDialog label={label} title={title} className="staff-btn staff-btn-secondary">
        {facts}
      </InfoDialog>
    );
  return (
    <ActionDialog
      label={label}
      variant="secondary"
      title={title}
      description={facts}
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
