import Link from "next/link";
import { DataTable, TableToolbar } from "@/components/staff/data-table";
import { ListFoot } from "@/components/staff/list-foot";
import { Empty, Unavailable } from "@/components/staff/states";
import { ToFleet } from "@/components/staff/to-fleet";
import { TransferTrips } from "@/components/staff/transfer-trips";
import { adminValueFailure } from "@/lib/api/admin-read";
import { createApiClient } from "@/lib/api/client";
import { getSessionToken } from "@/lib/auth/session";
import { formatMoney } from "@/lib/format";
import { shortDay } from "@/lib/staff/format";
import { NONE } from "@/lib/staff/none";
import type { PayoutLine } from "@/lib/staff/payouts";
import { noMatch, offsetOf, oneOf, searchOf } from "@/lib/staff/query";
import { payoutsHref, type PayoutQuery } from "./query";

const PAGE = 25;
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
        placeholder="Driver name"
        autoApply
        hidden={{ tab: "paid", ...(driver ? { driver } : {}) }}
        filters={[
          {
            // A switch between two lists, each one state: the list says it, no column repeats it.
            name: "status",
            label: "Show",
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
          <Unavailable
            what={sending ? "payments being sent" : "payments to drivers"}
            retryHref={payoutsHref({ ...base, offset })}
          />
        ) : (
          <DataTable<PayoutLine>
            caption={sending ? "Payments on their way" : "Payments the bank confirmed"}
            stack="rows"
            rows={page.items}
            rowKey={(row) => row.id}
            empty={
              <Empty>
                {q
                  ? noMatch(q)
                  : month === "this"
                    ? "No payments this month."
                    : month === "last"
                      ? "No payments last month."
                      : "No payments."}
              </Empty>
            }
            columns={[
              {
                key: "driver",
                header: "Driver",
                cell: (row) => (
                  <>
                    <Link
                      href={`/admin/drivers/${row.driver_profile_id}?tab=payments`}
                      className="staff-row-link font-medium"
                    >
                      {row.driver_name}
                    </Link>
                    <ToFleet name={row.fleet_name} />
                  </>
                ),
              },
              {
                key: "trips",
                header: "Trips",
                cell: (row) => <TransferTrips weeks={row.weeks} currency={row.currency} />,
              },
              {
                key: "date",
                header: sending ? "Sent" : "Paid",
                cell: (row) => {
                  const day = shortDay(sending ? row.sent_at : row.paid_at);
                  if (!day) return sending ? <span className="max-sm:hidden">Not yet</span> : NONE;
                  return (
                    <span className="staff-num">
                      {/* A payment being sent carries the day it was approved. */}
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
        {page ? (
          <ListFoot
            total={page.total}
            limit={PAGE}
            offset={offset}
            hrefFor={(next) => payoutsHref({ ...base, offset: next })}
          />
        ) : null}
      </section>
    </>
  );
}
