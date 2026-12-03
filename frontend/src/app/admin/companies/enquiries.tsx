import Link from "next/link";
import { ActionDialog, DialogField, MoreMenu } from "@/components/staff/action-dialog";
import { DataTable, TableToolbar } from "@/components/staff/data-table";
import { Facts } from "@/components/staff/review-layout";
import { Empty, Unavailable } from "@/components/staff/states";
import { Pagination } from "@/components/ui/pagination";
import { adminValueFailure } from "@/lib/api/admin-read";
import { createApiClient } from "@/lib/api/client";
import type { components } from "@/lib/api/schema";
import { getSessionToken } from "@/lib/auth/session";
import { shortDay, waitingFor } from "@/lib/staff/format";
import { offsetOf, oneOf, searchOf } from "@/lib/staff/query";
import { addFromEnquiryAction, closeEnquiryAction } from "./actions";
import { companiesHref, type CompaniesQuery } from "./query";

type Enquiry = components["schemas"]["StaffCampaignEnquiryRead"];

const PAGE = 25;
const EMPTY = {
  new: "No new enquiries.",
  added: "No enquiries added yet.",
  closed: "No closed enquiries.",
};

/** Website enquiries: add each as a company with its login, or close it. */
export async function Enquiries({
  query,
  canManage,
}: {
  query: CompaniesQuery;
  canManage: boolean;
}) {
  const status = oneOf(["added", "closed"] as const, query.status) ?? "new";
  const q = searchOf(query.q);
  const offset = offsetOf(query.offset);
  const page = await createApiClient(await getSessionToken())
    .GET("/api/v1/admin/campaign-enquiries", {
      params: { query: { status, q, limit: PAGE, offset } },
    })
    .then(({ data }) => data)
    .catch(adminValueFailure);
  const base = { tab: "enquiries", status, q };
  const now = new Date();
  return (
    <>
      <TableToolbar
        label="Find enquiries"
        q={q ?? ""}
        searchLabel="Company"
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
        clearHref={q || status !== "new" ? companiesHref({ tab: "enquiries" }) : undefined}
      />
      <section className="staff-surface" aria-label="Enquiries">
        {!page ? (
          <Unavailable retryHref={companiesHref({ ...base, offset: String(offset) })} />
        ) : (
          <DataTable<Enquiry>
            caption="Enquiries"
            rows={page.items}
            rowKey={(row) => row.id}
            empty={<Empty>{q ? `No match for "${q}".` : EMPTY[status]}</Empty>}
            columns={[
              {
                key: "company",
                header: "Company",
                cell: (row) =>
                  row.organization_id ? (
                    <Link
                      href={`/admin/companies/${row.organization_id}`}
                      className="staff-row-link font-medium"
                    >
                      {row.company}
                    </Link>
                  ) : (
                    <span className="font-medium">{row.company}</span>
                  ),
              },
              { key: "contact", header: "Contact", cell: (row) => row.contact_name },
              {
                key: "received",
                header: status === "new" ? "Waiting" : "Received",
                cell: (row) => (
                  <span className="staff-num">
                    {status === "new" ? waitingFor(row.created_at, now) : shortDay(row.created_at)}
                  </span>
                ),
              },
              {
                key: "brief",
                header: "What they need",
                cell: (row) => <span className="staff-clip">{row.brief}</span>,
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
          hrefFor={(value) => companiesHref({ ...base, offset: String(value) })}
        />
      ) : null}
    </>
  );
}

function EnquiryActions({ row }: { row: Enquiry }) {
  return (
    <span className="staff-section-actions justify-end">
      <ActionDialog
        label="Add company"
        variant="secondary"
        title={`Enquiry from ${row.company}`}
        description={
          <>
            <Facts
              narrow
              items={[
                { label: "Contact", value: row.contact_name },
                { label: "Phone", value: row.phone, private: true },
                {
                  label: "What they need",
                  value: <span className="whitespace-pre-line">{row.brief}</span>,
                },
              ]}
            />
            <p className="mt-3">Adds {row.company} and sends a login invite to this email.</p>
          </>
        }
        confirmLabel="Add company"
        action={addFromEnquiryAction}
        hidden={{ enquiry_id: row.id, company: row.company }}
      >
        <DialogField label="Login email">
          <input name="email" type="email" required maxLength={254} defaultValue={row.email} />
        </DialogField>
      </ActionDialog>
      <MoreMenu
        label={`More actions for ${row.company}`}
        items={[
          {
            kind: "dialog",
            label: "Close enquiry",
            title: `Close the enquiry from ${row.company}?`,
            confirmLabel: "Close enquiry",
            tone: "danger",
            action: closeEnquiryAction,
            hidden: { enquiry_id: row.id },
            children: (
              <DialogField label="Reason">
                <textarea name="reason" required minLength={3} maxLength={500} rows={3} />
              </DialogField>
            ),
          },
        ]}
      />
    </span>
  );
}
