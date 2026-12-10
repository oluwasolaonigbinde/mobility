import Link from "next/link";
import { ActionDialog, DialogField } from "@/components/staff/action-dialog";
import { Chip, type ChipTone } from "@/components/staff/chips";
import { DataTable, TableToolbar } from "@/components/staff/data-table";
import { Empty, Unavailable } from "@/components/staff/states";
import { Pagination } from "@/components/ui/pagination";
import { adminValueFailure } from "@/lib/api/admin-read";
import { createApiClient } from "@/lib/api/client";
import type { components } from "@/lib/api/schema";
import { getSessionToken } from "@/lib/auth/session";
import { formatMoney } from "@/lib/format";
import { projectedTripRows, summarizeProjectedDelta } from "@/lib/payouts/corrections";
import { shortDay } from "@/lib/staff/format";
import { offsetOf } from "@/lib/staff/query";
import { SearchSelect } from "../../search-select";
import { applyCorrectionAction, newCorrectionAction } from "./actions";
import { payoutsHref, type PayoutQuery } from "./query";

type Order = components["schemas"]["PayoutCorrectionOrderRead"];

const PAGE = 25;
const STATUSES = [
  { value: "", status: "draft", label: "Not applied yet" },
  { value: "applied", status: "executed", label: "Applied" },
  { value: "stale", status: "stale", label: "Out of date" },
  { value: "all", status: undefined, label: "All" },
] as const;
const STATUS_CHIP: Record<Order["status"], { label: string; tone?: ChipTone }> = {
  draft: { label: "Not applied yet", tone: "gold" },
  executed: { label: "Applied", tone: "green" },
  stale: { label: "Out of date", tone: "red" },
};

/** The day's pay change in one line: "+₦1,200.00 for 2 drivers". */
export function changeLine(order: Pick<Order, "projected_delta">): string | undefined {
  const summary = summarizeProjectedDelta(order.projected_delta);
  if (!summary) return undefined;
  const drivers = new Set(projectedTripRows(order.projected_delta).map((trip) => trip.driverId));
  const amount = formatMoney(summary.deltaTotal, summary.currency);
  const signed = Number(summary.deltaTotal) > 0 ? `+${amount}` : amount;
  return drivers.size
    ? `${signed} for ${drivers.size} ${drivers.size === 1 ? "driver" : "drivers"}`
    : signed;
}

/** Extra pay on any trip: the server needs the time it may be paid from. */
export function addsPay(order: Pick<Order, "projected_delta">): boolean {
  const trips = projectedTripRows(order.projected_delta);
  if (trips.length) return trips.some((trip) => Number(trip.change) > 0);
  return (summarizeProjectedDelta(order.projected_delta)?.adjustmentCount ?? 0) > 0;
}

/** Pay corrections: worked out for one campaign day, then applied. */
export async function Corrections({
  query,
  canCorrect,
}: {
  query: PayoutQuery;
  canCorrect: boolean;
}) {
  const filter = STATUSES.find((item) => item.value === (query.status ?? "")) ?? STATUSES[0];
  const offset = offsetOf(query.offset);
  const page = await createApiClient(await getSessionToken())
    .GET("/api/v1/admin/payouts/correction-orders", {
      params: {
        query: {
          status: filter.status,
          oldest_first: filter.status === "draft",
          limit: PAGE,
          offset,
        },
      },
    })
    .then(({ data }) => data)
    .catch(adminValueFailure);
  const toApply = filter.status === "draft";
  // Apply is offered on corrections still to apply: the Not applied yet list, or such rows in All.
  const canApply = canCorrect && (toApply || filter.value === "all");
  const base = { tab: "corrections", status: filter.value || undefined };
  return (
    <>
      <div className="staff-tab-head">
        <TableToolbar
          label="Corrections"
          autoApply
          hidden={{ tab: "corrections" }}
          filters={[
            {
              name: "status",
              label: "Status",
              value: filter.value,
              options: STATUSES.map((item) => ({ value: item.value, label: item.label })),
            },
          ]}
        />
        {canCorrect ? (
          <ActionDialog
            label="New correction"
            title="New correction"
            confirmLabel="Preview correction"
            action={newCorrectionAction}
          >
            <SearchSelect kind="campaign" name="campaign_id" label="Campaign" />
            <DialogField label="Day">
              <input name="lagos_day" type="date" required />
            </DialogField>
            <DialogField label="Reason">
              <textarea name="reason" required minLength={3} maxLength={500} />
            </DialogField>
          </ActionDialog>
        ) : null}
      </div>
      <section className="staff-surface" aria-label="Corrections">
        {!page ? (
          <Unavailable retryHref={payoutsHref({ ...base, offset })} />
        ) : (
          <DataTable<Order>
            caption={`Corrections: ${filter.label}`}
            rows={page.items}
            rowKey={(order) => order.id}
            stack="rows"
            empty={
              <Empty>
                {toApply
                  ? "No corrections waiting to be applied."
                  : filter.status === "executed"
                    ? "No corrections applied."
                    : filter.status === "stale"
                      ? "No corrections out of date."
                      : "No corrections."}
              </Empty>
            }
            columns={[
              {
                key: "campaign",
                header: "Campaign",
                cell: (order) => (
                  <Link
                    href={`/admin/campaigns/${order.campaign_id}`}
                    className="staff-row-link font-medium"
                  >
                    {order.campaign_name ?? "Campaign"}
                  </Link>
                ),
              },
              {
                key: "day",
                header: "Day",
                cell: (order) => (
                  <span className="staff-num">
                    <span className="sm:hidden">Day </span>
                    {shortDay(`${order.lagos_day}T12:00:00+01:00`) ?? order.lagos_day}
                  </span>
                ),
              },
              {
                key: "change",
                header: "Change",
                cell: (order) => <span className="staff-num">{changeLine(order) ?? "—"}</span>,
              },
              {
                key: "reason",
                header: "Reason",
                cell: (order) => <span className="staff-clip">{order.reason}</span>,
              },
              {
                key: "status",
                header: "Status",
                phone: "amount",
                cell: (order) => (
                  <Chip tone={STATUS_CHIP[order.status].tone}>
                    {STATUS_CHIP[order.status].label}
                  </Chip>
                ),
              },
              {
                key: "when",
                header: filter.status === "executed" ? "Applied" : "Created",
                cell: (order) => (
                  <span className="staff-num">
                    <span className="sm:hidden">
                      {filter.status === "executed" ? "Applied " : "Created "}
                    </span>
                    {shortDay(filter.status === "executed" ? order.executed_at : order.created_at)}
                  </span>
                ),
              },
              ...(canApply
                ? [
                    {
                      key: "apply",
                      header: "Action",
                      align: "end" as const,
                      phone: "action" as const,
                      cell: (order: Order) =>
                        order.status !== "draft" ? null : (
                          <ActionDialog
                            label="Apply"
                            variant="secondary"
                            className="staff-btn staff-btn-secondary staff-btn-small"
                            title="Apply this correction?"
                            description={changeLine(order)}
                            confirmLabel="Apply"
                            action={applyCorrectionAction}
                            hidden={{ order_id: order.id }}
                          >
                            <DialogField label="Reason">
                              <textarea name="reason" required minLength={3} maxLength={500} />
                            </DialogField>
                            {addsPay(order) ? (
                              <DialogField label="Extra pay can be paid from">
                                <input name="release_at" type="datetime-local" required />
                              </DialogField>
                            ) : null}
                          </ActionDialog>
                        ),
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
          hrefFor={(next) => payoutsHref({ ...base, offset: next })}
        />
      ) : null}
    </>
  );
}
