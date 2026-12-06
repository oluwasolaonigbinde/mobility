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
import { offsetOf } from "@/lib/staff/query";
import { recordContactAction } from "./actions";
import { contactPurpose, inboxHref, type InboxQuery } from "./query";

type Task = components["schemas"]["ManualContactTaskRead"];

const PAGE = 25;
const OUTCOMES = [
  { value: "reached", label: "Reached" },
  { value: "attempted", label: "No answer" },
  { value: "failed", label: "Couldn't reach" },
] as const;
const outcomeWords = (value: string | null) =>
  OUTCOMES.find((item) => item.value === value)?.label ?? "Done";

/** Drivers to call by hand (a job offer or released pay), and what happened. */
export async function Contact({ query, canRecord }: { query: InboxQuery; canRecord: boolean }) {
  const all = query.status === "all";
  const offset = offsetOf(query.offset);
  const page = await createApiClient(await getSessionToken())
    .GET("/api/v1/admin/manual-driver-contact-tasks", {
      params: {
        query: all
          ? { history: false, limit: PAGE, offset }
          : { open_only: true, history: false, oldest_first: true, limit: PAGE, offset },
      },
    })
    .then(({ data }) => data)
    .catch(adminValueFailure);
  const base = { tab: "contact", status: all ? "all" : undefined };
  const now = new Date();
  const open = (task: Task) => task.status === "open" && !task.completed_at;
  return (
    <>
      <TableToolbar
        label="Filter driver contact"
        hidden={{ tab: "contact" }}
        autoApply
        filters={[
          {
            name: "status",
            label: "Status",
            value: all ? "all" : "",
            options: [
              { value: "", label: "Open" },
              { value: "all", label: "All" },
            ],
          },
        ]}
      />
      <section className="staff-surface" aria-label="Driver contact">
        {!page ? (
          <Unavailable retryHref={inboxHref({ ...base, offset: String(offset) })} />
        ) : (
          <DataTable<Task>
            caption="Drivers to contact"
            rows={page.items}
            rowKey={(row) => row.id}
            empty={<Empty>{all ? "No contact tasks." : "No drivers to contact."}</Empty>}
            stack="rows"
            columns={[
              {
                key: "driver",
                header: "Driver",
                cell: (row) => (
                  <Link
                    href={`/admin/drivers/${row.driver_profile_id}`}
                    className="staff-row-link font-medium"
                  >
                    {row.driver_name ?? "Driver"}
                  </Link>
                ),
              },
              {
                key: "why",
                header: "Why",
                cell: (row) => (
                  <>
                    {/* A phone row has no column names: "Other" alone says nothing. */}
                    <span className="sm:hidden">Why: </span>
                    {contactPurpose(row.purpose)}
                  </>
                ),
              },
              {
                key: "phone",
                header: "Phone",
                cell: (row) => <span className="staff-num">{row.masked_phone}</span>,
              },
              {
                key: "since",
                header: all ? "Status" : "Waiting",
                align: all ? undefined : "end",
                phone: all ? undefined : ("amount" as const),
                cell: (row) =>
                  all ? (
                    open(row) ? (
                      "Open"
                    ) : (
                      `${outcomeWords(row.completion_outcome)} · ${shortDay(row.completed_at) ?? ""}`
                    )
                  ) : (
                    <span className="staff-num">
                      <span className="sm:hidden">Waiting </span>
                      {waitingFor(row.created_at, now)}
                    </span>
                  ),
              },
              ...(canRecord
                ? [
                    {
                      key: "actions",
                      header: "Actions",
                      align: "end" as const,
                      cell: (row: Task) =>
                        open(row) ? (
                          <ActionDialog
                            label="Record outcome"
                            variant="secondary"
                            title={`Contact ${row.driver_name ?? "driver"}`}
                            confirmLabel="Save"
                            action={recordContactAction}
                            hidden={{ task_id: row.id }}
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
                        ) : null,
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
