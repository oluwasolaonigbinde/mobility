import Link from "next/link";
import { ActionDialog, DialogField } from "@/components/staff/action-dialog";
import { DataTable, TableToolbar } from "@/components/staff/data-table";
import { Empty, Unavailable } from "@/components/staff/states";
import { Pagination } from "@/components/ui/pagination";
import { adminValueFailure } from "@/lib/api/admin-read";
import { createApiClient } from "@/lib/api/client";
import type { components } from "@/lib/api/schema";
import { getSessionToken } from "@/lib/auth/session";
import { shortDay, waitingFor } from "@/lib/staff/format";
import { offsetOf, oneOf, searchOf } from "@/lib/staff/query";
import { addFromEnquiryAction, closeEnquiryAction } from "../companies/actions";
import { inboxHref, type InboxQuery } from "./query";

type Enquiry = components["schemas"]["StaffCampaignEnquiryRead"];

const PAGE = 25;
const EMPTY = {
  new: "No new enquiries.",
  added: "No enquiries added yet.",
  closed: "No closed enquiries.",
};

/** Website enquiries: read each in full, then add it as a company with its login, or close it. */
export async function Enquiries({ query, canManage }: { query: InboxQuery; canManage: boolean }) {
  const status = oneOf(["added", "closed"] as const, query.status) ?? "new";
  const q = searchOf(query.q);
  const offset = offsetOf(query.offset);
  const page = await createApiClient(await getSessionToken())
    .GET("/api/v1/admin/campaign-enquiries", {
      params: { query: { status, q, limit: PAGE, offset } },
    })
    .then(({ data }) => data)
    .catch(adminValueFailure);
  const base = { tab: "enquiries", status: status === "new" ? undefined : status, q };
  const now = new Date();
  return (
    <>
      <TableToolbar
        label="Find enquiries"
        q={q ?? ""}
        searchLabel="Company, contact or email"
        hidden={{ tab: "enquiries" }}
        filters={[
          {
            name: "status",
            label: "Status",
            value: status === "new" ? "" : status,
            options: [
              { value: "", label: "New" },
              { value: "added", label: "Added" },
              { value: "closed", label: "Closed" },
            ],
          },
        ]}
        clearHref={q || status !== "new" ? inboxHref({ tab: "enquiries" }) : undefined}
      />
      <section className="staff-surface" aria-label="Enquiries">
        {!page ? (
          <Unavailable retryHref={inboxHref({ ...base, offset: String(offset) })} />
        ) : (
          <DataTable<Enquiry>
            caption="Enquiries"
            rows={page.items}
            rowKey={(row) => row.id}
            stack="rows"
            empty={<Empty>{q ? `No match for "${q}".` : EMPTY[status]}</Empty>}
            columns={[
              {
                key: "enquiry",
                header: "Enquiry",
                cell: (row) => (
                  <div className="grid min-w-0 gap-1">
                    {row.organization_id ? (
                      <Link
                        href={`/admin/companies/${row.organization_id}`}
                        className="staff-row-link font-medium"
                      >
                        {row.company}
                      </Link>
                    ) : (
                      <span className="font-medium">{row.company}</span>
                    )}
                    <EnquiryText row={row} />
                  </div>
                ),
              },
              {
                key: "contact",
                header: "Contact",
                cell: (row) => (
                  <>
                    <span className="sm:hidden">Contact </span>
                    <span data-feedback-private>{row.contact_name}</span>
                  </>
                ),
              },
              {
                key: "received",
                header: status === "new" ? "Waiting" : "Received",
                cell: (row) => (
                  <span className="staff-num">
                    <span className="sm:hidden">{status === "new" ? "Waiting " : "Received "}</span>
                    {status === "new" ? waitingFor(row.created_at, now) : shortDay(row.created_at)}
                  </span>
                ),
              },
              ...(canManage && status === "new"
                ? [
                    {
                      key: "actions",
                      header: "Actions",
                      align: "end" as const,
                      cell: (row: Enquiry) => <EnquiryActions row={row} />,
                    },
                  ]
                : []),
            ]}
          />
        )}
      </section>
      {page ? (
        <Pagination
          total={page.total}
          limit={PAGE}
          offset={offset}
          hrefFor={(value) => inboxHref({ ...base, offset: String(value) })}
        />
      ) : null}
    </>
  );
}

/** The first line of what they wrote; opening it shows all of it and how to reach them. */
function EnquiryText({ row }: { row: Enquiry }) {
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

function EnquiryActions({ row }: { row: Enquiry }) {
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
