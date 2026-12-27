import Link from "next/link";
import { PortalIcon } from "@/components/brand/portal-icon";
import { ActionDialog, DialogField } from "@/components/staff/action-dialog";
import { Facts } from "@/components/staff/review-layout";
import { Empty, Unavailable } from "@/components/staff/states";
import { adminValueFailure } from "@/lib/api/admin-read";
import { createApiClient } from "@/lib/api/client";
import { ApiError } from "@/lib/api/errors";
import { getSessionToken } from "@/lib/auth/session";
import { shortDay } from "@/lib/staff/format";
import { addFromEnquiryAction, closeEnquiryAction } from "../companies/actions";
import { viewHref, type InboxView } from "./query";
import { closedOn, type Enquiry } from "./sources";
import { RowStatus } from "./status";

/** The start of what they wrote, on one line; View shows all of it. */
export function EnquiryLine({ row }: { row: Enquiry }) {
  return (
    <span className="staff-inbox-oneline" data-feedback-private="">
      {row.brief}
    </span>
  );
}

type Read = { state: "ready"; row: Enquiry } | { state: "missing" } | { state: "failed" };

async function readEnquiry(id: string): Promise<Read> {
  try {
    const { data } = await createApiClient(await getSessionToken()).GET(
      "/api/v1/admin/campaign-enquiries/{enquiry_id}",
      { params: { path: { enquiry_id: id } } },
    );
    return data && data.id === id ? { state: "ready", row: data } : { state: "failed" };
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) return { state: "missing" };
    adminValueFailure(error);
    return { state: "failed" };
  }
}

/**
 * One website enquiry, alone at every width like a conversation: all they wrote and how to
 * reach them, and (with the right, while it is new) adding it as a company or closing it.
 * Either action goes back to the table it was opened from.
 */
export async function OpenEnquiry({
  id,
  view,
  can,
}: {
  id: string;
  view: InboxView;
  can: { manage: boolean };
}) {
  const read = await readEnquiry(id);
  const back = viewHref(view);
  const backLink = (
    <Link href={back} className="staff-link staff-inbox-back">
      <PortalIcon name="arrow" className="rotate-180" />
      Inbox
    </Link>
  );
  if (read.state !== "ready")
    return (
      <section className="staff-inbox-pane staff-surface" aria-label="Enquiry">
        {backLink}
        {read.state === "missing" ? (
          <Empty>This enquiry no longer exists.</Empty>
        ) : (
          <Unavailable what="enquiries" retryHref={viewHref(view, { enquiry: id })} />
        )}
      </section>
    );

  const { row } = read;
  const closed = closedOn({ kind: "enquiry", row });
  return (
    <section className="staff-inbox-pane staff-surface" aria-labelledby="enquiry-title">
      {backLink}
      <header className="staff-inbox-head">
        <div className="min-w-0">
          <h2 id="enquiry-title" className="staff-inbox-name">
            {row.organization_id ? (
              <Link href={`/admin/companies/${row.organization_id}`} className="staff-row-link">
                {row.company}
              </Link>
            ) : (
              row.company
            )}
          </h2>
          <div className="staff-inbox-meta">
            <RowStatus item={{ kind: "enquiry", row }} />
            <span>Enquiry</span>
          </div>
        </div>
      </header>
      <div className="staff-inbox-facts">
        <Facts
          narrow
          items={[
            { label: "Contact", value: row.contact_name, private: true },
            { label: "Email", value: row.email, private: true },
            { label: "Phone", value: row.phone, private: true },
            { label: "Received", value: shortDay(row.created_at) },
            ...(closed ? [{ label: "Closed", value: shortDay(closed) }] : []),
          ]}
        />
      </div>
      <p className="staff-inbox-text" data-feedback-private="">
        {row.brief}
      </p>
      {can.manage && row.status === "new" ? <EnquiryActions row={row} next={back} /> : null}
    </section>
  );
}

function EnquiryActions({ row, next }: { row: Enquiry; next: string }) {
  return (
    <div className="staff-section-actions">
      <ActionDialog
        label="Add as company"
        variant="secondary"
        title={`Add ${row.company} as a company`}
        description={`This adds ${row.company} and, in the same step, sends the login invite to this email.`}
        confirmLabel="Add company"
        action={addFromEnquiryAction}
        hidden={{ enquiry_id: row.id, company: row.company }}
        next={next}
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
        next={next}
      >
        <DialogField label="Reason">
          <textarea name="reason" required minLength={3} maxLength={500} rows={3} />
        </DialogField>
      </ActionDialog>
    </div>
  );
}
