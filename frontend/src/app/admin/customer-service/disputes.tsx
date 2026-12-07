import Link from "next/link";
import { Chip, type ChipTone } from "@/components/staff/chips";
import { DataTable, TableToolbar } from "@/components/staff/data-table";
import { Empty, Unavailable } from "@/components/staff/states";
import { Pagination } from "@/components/ui/pagination";
import { adminValueFailure } from "@/lib/api/admin-read";
import { createApiClient } from "@/lib/api/client";
import type { components } from "@/lib/api/schema";
import { getSessionToken } from "@/lib/auth/session";
import { moneyFigure, shortDay, waitingFor } from "@/lib/staff/format";
import { offsetOf } from "@/lib/staff/query";
import { inboxHref, type InboxQuery } from "./query";

type Dispute = components["schemas"]["AdminFraudDisputeRead"];

const PAGE = 25;
const REVIEW: Record<string, { label: string; tone?: ChipTone }> = {
  open: { label: "For review", tone: "gold" },
  confirmed: { label: "Problem confirmed", tone: "red" },
  dismissed: { label: "Cleared", tone: "green" },
};

/** Drivers disputing a trip review; each is answered on the trip review itself. */
export async function Disputes({ query }: { query: InboxQuery }) {
  const replied = query.status === "replied";
  const offset = offsetOf(query.offset);
  const page = await createApiClient(await getSessionToken())
    .GET("/api/v1/admin/fraud-disputes", {
      params: {
        query: {
          status: replied ? "replied" : "open",
          oldest_first: !replied,
          limit: PAGE,
          offset,
        },
      },
    })
    .then(({ data }) => data)
    .catch(adminValueFailure);
  const base = { tab: "disputes", status: replied ? "replied" : undefined };
  const now = new Date();
  return (
    <>
      <TableToolbar
        label="Filter disputes"
        hidden={{ tab: "disputes" }}
        autoApply
        filters={[
          {
            name: "status",
            label: "Status",
            value: replied ? "replied" : "",
            options: [
              { value: "", label: "Waiting" },
              { value: "replied", label: "Replied" },
            ],
          },
        ]}
      />
      <section className="staff-surface" aria-label="Trip disputes">
        {!page ? (
          <Unavailable retryHref={inboxHref({ ...base, offset: String(offset) })} />
        ) : (
          <DataTable<Dispute>
            caption="Trip disputes"
            rows={page.items}
            rowKey={(row) => row.id}
            empty={<Empty>{replied ? "No replied disputes." : "No disputes waiting."}</Empty>}
            stack="rows"
            columns={[
              {
                key: "driver",
                header: "Driver",
                cell: (row) => (
                  <Link
                    href={`/admin/compliance/trips/${row.fraud_flag_id}`}
                    className="staff-row-link font-medium"
                  >
                    {row.driver_name ?? "Driver"}
                  </Link>
                ),
              },
              {
                key: "trip",
                header: "Trip",
                cell: (row) =>
                  [shortDay(row.trip_started_at), row.campaign_name].filter(Boolean).join(" · ") ||
                  "—",
              },
              {
                key: "review",
                header: "Review",
                cell: (row) => {
                  const look = row.flag_status ? REVIEW[row.flag_status] : undefined;
                  return look ? (
                    <span className="grid gap-1">
                      <Chip tone={look.tone}>{look.label}</Chip>
                      {row.flag_reason_label ? (
                        <span className="text-muted text-[0.8125rem]">{row.flag_reason_label}</span>
                      ) : null}
                    </span>
                  ) : (
                    "—"
                  );
                },
              },
              {
                key: "held",
                header: "Pay held",
                align: "end",
                phone: "amount",
                cell: (row) =>
                  row.held_amount ? (
                    <span className="staff-num">
                      {/* A phone row has no column names: the amount says what it is. */}
                      <span className="sm:hidden">Held </span>
                      {moneyFigure(row.held_amount)}
                    </span>
                  ) : (
                    // Nothing held: a phone row leaves it out rather than show a bare dash.
                    <span className="max-sm:hidden">—</span>
                  ),
              },
              {
                key: "sent",
                header: replied ? "Replied" : "Waiting",
                align: "end",
                cell: (row) => (
                  <span className="staff-num">
                    <span className="sm:hidden">{replied ? "Replied " : "Waiting "}</span>
                    {replied ? shortDay(row.replied_at) : waitingFor(row.created_at, now)}
                  </span>
                ),
              },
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
