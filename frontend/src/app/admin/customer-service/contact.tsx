import Link from "next/link";
import { ActionDialog, DialogField } from "@/components/staff/action-dialog";
import { PhoneLink } from "@/components/staff/contact-links";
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
 * A driver contact's pop-up, opened by the driver's name (which the whole row stands for) or
 * by View: the masked number, why, and the driver's record. Still to be called, it then asks
 * (with the right to record) what happened; finished, it shows the recorded outcome and when,
 * read only. Without the right, or once finished, it is the facts and Close.
 */
export function ContactView({
  task,
  opener,
  canRecord,
  finished = false,
}: {
  task: Task;
  opener: "name" | "view";
  canRecord: boolean;
  finished?: boolean;
}) {
  const name = task.driver_name ?? "driver";
  const label =
    opener === "name" ? (
      (task.driver_name ?? "Driver")
    ) : (
      <>
        View <span className="sr-only">{name}</span>
      </>
    );
  const className =
    opener === "name" ? "staff-row-link font-medium" : "staff-btn staff-btn-secondary";
  const title = `Contact ${name}`;
  const facts = (
    <div className="grid justify-items-start gap-3">
      <Facts
        narrow
        items={[
          {
            label: "Phone",
            // The full number, only for staff who may record the call (the server decides).
            private: Boolean(task.phone),
            value: task.phone ? (
              <PhoneLink number={task.phone} />
            ) : (
              <span className="staff-num">{task.masked_phone}</span>
            ),
          },
          { label: "Reason", value: contactPurpose(task.purpose) },
          ...(finished
            ? [
                { label: "Outcome", value: outcomeWords(task.completion_outcome) },
                { label: "Recorded", value: shortDay(task.completed_at) },
              ]
            : []),
        ]}
      />
      <Link href={`/admin/drivers/${task.driver_profile_id}`} className="staff-link">
        Open driver
      </Link>
    </div>
  );
  if (!canRecord || finished)
    return (
      <InfoDialog label={label} title={title} className={className}>
        {facts}
      </InfoDialog>
    );
  return (
    <ActionDialog
      label={label}
      className={className}
      title={title}
      description={facts}
      confirmLabel="Save outcome"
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
