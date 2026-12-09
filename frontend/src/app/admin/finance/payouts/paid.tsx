import Link from "next/link";
import { Chip, type ChipTone } from "@/components/staff/chips";
import { DataTable, TableToolbar } from "@/components/staff/data-table";
import { Empty, Unavailable } from "@/components/staff/states";
import { Pagination } from "@/components/ui/pagination";
import { adminValueFailure } from "@/lib/api/admin-read";
import { createApiClient } from "@/lib/api/client";
import { getSessionToken } from "@/lib/auth/session";
import { formatMoney } from "@/lib/format";
import { shortDay } from "@/lib/staff/format";
import { NONE } from "@/lib/staff/none";
import type { PayoutLine } from "@/lib/staff/payouts";
import { offsetOf, oneOf, searchOf } from "@/lib/staff/query";
import { payoutsHref, type PayoutQuery } from "./query";

const PAGE = 25;
const STATUS_CHIP: Record<PayoutLine["status"], { label: string; tone?: ChipTone }> = {
  paid: { label: "Paid", tone: "green" },
  sending: { label: "Sending", tone: "gold" },
  failed: { label: "Failed", tone: "red" },
};
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Payments the bank confirmed (by month), or the ones still on their way. */
export async function Paid({ query }: { query: PayoutQuery }) {
  const sending = query.status === "sending";
  const month = sending ? undefined : oneOf(["this", "last"] as const, query.month);
  const q = searchOf(query.q);
  const driver = query.driver && UUID.test(query.driver) ? query.driver : undefined;
  const offset = offsetOf(query.offset);
  const page = await createApiClient(await getSessionToken())
    .GET("/api/v1/admin/payout-lines", {
      params: {
        query: {
          state: sending ? "sending" : "paid",
          month,
          q,
          driver_profile_id: driver,
          limit: PAGE,
          offset,
        },
      },
    })
    .then(({ data }) => data)
    .catch(adminValueFailure);
  const base = { tab: "paid", status: sending ? "sending" : undefined, month, q, driver };
  const filtered = Boolean(q || driver || month || sending);
  return (
    <>
      <TableToolbar
        label="Find payments"
        q={q ?? ""}
        searchLabel="Driver"
        autoApply
        hidden={{ tab: "paid", ...(driver ? { driver } : {}) }}
        filters={[
          {
            name: "status",
            label: "Status",
            value: sending ? "sending" : "",
            options: [
              { value: "", label: "Paid" },
              { value: "sending", label: "Sending" },
            ],
          },
          ...(sending
            ? []
            : [
                {
                  name: "month",
                  label: "Month",
                  value: month ?? "",
                  options: [
                    { value: "", label: "All" },
                    { value: "this", label: "This month" },
                    { value: "last", label: "Last month" },
                  ],
                },
              ]),
        ]}
        clearHref={filtered ? payoutsHref({ tab: "paid" }) : undefined}
      />
      <section className="staff-surface" aria-label={sending ? "Sending" : "Paid"}>
        {!page ? (
          <Unavailable retryHref={payoutsHref({ ...base, offset })} />
        ) : (
          <DataTable<PayoutLine>
            caption={sending ? "Payments on their way" : "Payments the bank confirmed"}
            stack="rows"
            rows={page.items}
            rowKey={(row) => row.id}
            empty={
              <Empty>
                {q ? `No match for "${q}".` : month ? "No payments in this month." : "No payments."}
              </Empty>
            }
            columns={[
              {
                key: "driver",
                header: "Driver",
                cell: (row) => (
                  <Link
                    href={`/admin/drivers/${row.driver_profile_id}?tab=payments`}
                    className="staff-row-link font-medium"
                  >
                    {row.driver_name}
                  </Link>
                ),
              },
              {
                key: "for",
                header: "For",
                cell: (row) => (
                  <span className="grid">
                    <span>{row.campaign_name ?? "Trip pay"}</span>
                    {row.trip_day ? (
                      <span className="staff-sub staff-num">
                        <span className="sm:hidden">Trip day </span>
                        {shortDay(`${row.trip_day}T12:00:00+01:00`)}
                      </span>
                    ) : null}
                  </span>
                ),
              },
              {
                key: "date",
                header: sending ? "Sent" : "Paid",
                cell: (row) => {
                  const day = shortDay(sending ? row.sent_at : row.paid_at);
                  if (!day) return sending ? <span className="max-sm:hidden">Not yet</span> : NONE;
                  return (
                    <span className="staff-num">
                      {/* A payment being sent carries the day its batch was approved. */}
                      <span className="sm:hidden">{sending ? "Approved " : "Paid "}</span>
                      {day}
                    </span>
                  );
                },
              },
              {
                key: "by",
                header: "By",
                cell: (row) =>
                  row.automatic ? (
                    "Automatic"
                  ) : row.by_name ? (
                    <>
                      <span className="sm:hidden">By </span>
                      {row.by_name}
                    </>
                  ) : (
                    NONE
                  ),
              },
              {
                key: "status",
                header: "Status",
                cell: (row) => (
                  <Chip tone={STATUS_CHIP[row.status].tone}>{STATUS_CHIP[row.status].label}</Chip>
                ),
              },
              {
                key: "amount",
                header: "Amount",
                align: "end",
                cell: (row) => (
                  <span className="staff-num">{formatMoney(row.amount, row.currency)}</span>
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
          hrefFor={(next) => payoutsHref({ ...base, offset: next })}
        />
      ) : null}
    </>
  );
}
