import { ActionDialog, DialogField } from "@/components/staff/action-dialog";
import { MailLink, PhoneLink } from "@/components/staff/contact-links";
import { RecordHeader } from "@/components/staff/record-header";
import { Facts } from "@/components/staff/review-layout";
import { Empty, Unavailable } from "@/components/staff/states";
import { adminValueFailure } from "@/lib/api/admin-read";
import { createApiClient } from "@/lib/api/client";
import { ApiError } from "@/lib/api/errors";
import { getSessionToken } from "@/lib/auth/session";
import { receivedLine, shortDay } from "@/lib/staff/format";
import { addFromEnquiryAction, closeEnquiryAction } from "../companies/actions";
import { viewHref, type InboxView } from "./query";
import { closedOn, type Enquiry } from "./sources";
import { TitleStatus, rowStatus } from "./status";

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
  const list = viewHref(view);
  const back = { label: "Inbox", href: list, fixed: true };
  if (read.state !== "ready")
    return (
      <>
        <RecordHeader back={back} title="Website enquiry" />
        <section className="staff-surface" aria-label="Enquiry">
          {read.state === "missing" ? (
            <Empty>This enquiry no longer exists.</Empty>
          ) : (
            <Unavailable what="this enquiry" retryHref={viewHref(view, { enquiry: id })} />
          )}
        </section>
      </>
    );

  const { row } = read;
  const status = rowStatus({ kind: "enquiry", row });
  const closed = closedOn({ kind: "enquiry", row });
  return (
    <>
      <RecordHeader
        back={back}
        title={row.company}
        titleHref={row.organization_id ? `/admin/companies/${row.organization_id}` : undefined}
        status={<TitleStatus {...status} />}
        sub={receivedLine("Website enquiry", row.created_at)}
      />
      <section className="staff-inbox-pane staff-surface" aria-label="Enquiry">
        <p className="staff-inbox-text" data-feedback-private="">
          {row.brief}
        </p>
        <div className="staff-inbox-facts">
          <Facts
            narrow
            items={[
              { label: "Contact", value: row.contact_name, private: true },
              {
                label: "Email",
                value: row.email ? <MailLink address={row.email} /> : undefined,
                private: true,
              },
              {
                label: "Phone",
                value: row.phone ? <PhoneLink number={row.phone} /> : undefined,
                private: true,
              },
              ...(closed
                ? [
                    {
                      label: "Closed",
                      value: (
                        <>
                          {shortDay(closed)}
                          {status.notes.map((note) => (
                            <span key={note} className="staff-sub">
                              {note}
                            </span>
                          ))}
                        </>
                      ),
                    },
                  ]
                : []),
            ]}
          />
        </div>
        {can.manage && row.status === "new" ? <EnquiryActions row={row} next={list} /> : null}
      </section>
    </>
  );
}

function EnquiryActions({ row, next }: { row: Enquiry; next: string }) {
  return (
    <div className="staff-section-actions">
      <ActionDialog
        label="Add as company"
        title={`Add ${row.company} as a company`}
        description="The login invite goes to this email."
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
        description="They aren't told, and it can't be reopened."
        confirmLabel="Close enquiry"
        tone="danger"
        action={closeEnquiryAction}
        hidden={{ enquiry_id: row.id }}
        next={next}
      >
        <DialogField label="Reason" hint="Only staff see this.">
          <textarea name="reason" required minLength={3} maxLength={500} rows={3} />
        </DialogField>
      </ActionDialog>
    </div>
  );
}
