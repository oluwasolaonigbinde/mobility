import { ActionDialog, DialogField } from "@/components/staff/action-dialog";
import { addFromEnquiryAction, closeEnquiryAction } from "../companies/actions";
import type { Enquiry } from "./sources";

/** The first line of what they wrote; opening it shows all of it and how to reach them. */
export function EnquiryText({ row }: { row: Enquiry }) {
  return (
    <details className="staff-disclosure" data-feedback-private="">
      <summary>
        <span className="staff-disclosure-text">{row.brief}</span>
        <span className="staff-disclosure-more" aria-hidden="true">
          Read all
        </span>
      </summary>
      <p className="staff-sub">{[row.email, row.phone].filter(Boolean).join(" · ")}</p>
    </details>
  );
}

export function EnquiryActions({ row }: { row: Enquiry }) {
  return (
    <span className="staff-section-actions justify-end">
      <ActionDialog
        label="Add as company"
        variant="secondary"
        title={`Add ${row.company} as a company`}
        description={`This adds ${row.company} and, in the same step, sends the login invite to this email.`}
        confirmLabel="Add company"
        action={addFromEnquiryAction}
        hidden={{ enquiry_id: row.id, company: row.company }}
      >
        <DialogField label="Login email">
          <input
            name="email"
            type="email"
            required
            maxLength={254}
            defaultValue={row.email}
            data-feedback-private
          />
        </DialogField>
      </ActionDialog>
      <ActionDialog
        label="Close enquiry"
        variant="secondary"
        title={`Close the enquiry from ${row.company}?`}
        confirmLabel="Close enquiry"
        tone="danger"
        action={closeEnquiryAction}
        hidden={{ enquiry_id: row.id }}
      >
        <DialogField label="Reason">
          <textarea name="reason" required minLength={3} maxLength={500} rows={3} />
        </DialogField>
      </ActionDialog>
    </span>
  );
}
