import Link from "next/link";
import { ActionDialog, DialogField } from "@/components/staff/action-dialog";
import { ListFoot } from "@/components/staff/list-foot";
import { Chip, type ChipTone } from "@/components/staff/chips";
import { DataTable, TableToolbar } from "@/components/staff/data-table";
import { Empty, Unavailable } from "@/components/staff/states";
import { adminValueFailure } from "@/lib/api/admin-read";
import { createApiClient } from "@/lib/api/client";
import type { components } from "@/lib/api/schema";
import { getSessionToken } from "@/lib/auth/session";
import { formatDuration, formatMoney } from "@/lib/format";
import { readCorrection, type CorrectionTrip } from "@/lib/payouts/corrections";
import { payWeek, plural, shortDay } from "@/lib/staff/format";
import { NONE } from "@/lib/staff/none";
import { sumMoney } from "@/lib/staff/payouts";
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
  executed: { label: "Applied", tone: "quiet" },
  stale: { label: "Out of date", tone: "red" },
};

/** The week's pay change in one line: "+₦1,200.00 on 1 trip". */
function changeLine(correction: ReturnType<typeof readCorrection>): string | undefined {
  if (!correction) return undefined;
  const { delta, currency, trips } = correction;
  const amount = `${Number(delta) > 0 ? "+" : ""}${formatMoney(delta, currency)}`;
  const changed = trips.filter((trip) => Number(trip.delta_amount) !== 0).length;
  return changed ? `${amount} on ${plural(changed, "trip", "trips")}` : amount;
}

const beforeAfter = (before: string, after: string) =>
  before === after ? after : `${before} → ${after}`;

/** The week's trips, each with its campaign and its hours and pay before and after. */
function CorrectionTrips({ trips }: { trips: CorrectionTrip[] }) {
  return trips.length ? (
    <ul className="grid gap-3 text-sm" aria-label="Trips in this week">
      {trips.map((trip) => (
        <li key={trip.trip_session_id}>
          <p className="font-medium">
            {shortDay(trip.started_at)}, {trip.campaign_name}
          </p>
          <p>
            Hours{" "}
            {beforeAfter(
              formatDuration(trip.previous_eligible_seconds),
              formatDuration(trip.eligible_seconds),
            )}
          </p>
          <p>
            Pay{" "}
            {beforeAfter(
              formatMoney(trip.previous_posted_amount, trip.currency),
              formatMoney(
                sumMoney([trip.previous_posted_amount, trip.delta_amount]),
                trip.currency,
              ),
            )}
          </p>
        </li>
      ))}
    </ul>
  ) : null;
}

/** Pay corrections: worked out for one driver's week, then applied. */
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
            <SearchSelect name="driver_profile_id" label="Driver" />
            <DialogField
              label="Week"
              hint="Choose any day in the week. The whole week, Monday to Sunday, is corrected."
            >
              <input name="lagos_week_start" type="date" required />
            </DialogField>
            <DialogField label="Reason">
              <textarea name="reason" required minLength={3} maxLength={500} />
            </DialogField>
          </ActionDialog>
        ) : null}
      </div>
      <section className="staff-surface" aria-label="Corrections">
        {!page ? (
          <Unavailable what="corrections" retryHref={payoutsHref({ ...base, offset })} />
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
                key: "driver",
                header: "Driver",
                cell: (order) => (
                  <Link
                    href={`/admin/drivers/${order.driver_profile_id}`}
                    className="staff-row-link font-medium"
                  >
                    {order.driver_name ?? "Driver"}
                  </Link>
                ),
              },
              {
                key: "week",
                header: "Week",
                cell: (order) => (
                  <span className="staff-num">{payWeek(order.lagos_week_start)}</span>
                ),
              },
              {
                key: "change",
                header: "Change",
                cell: (order) => {
                  const correction = readCorrection(order.projected_delta);
                  const change = (
                    <span className="staff-num">{changeLine(correction) ?? NONE}</span>
                  );
                  return correction?.trips.length ? (
                    <details>
                      <summary className="cursor-pointer">{change}</summary>
                      <div className="mt-2">
                        <CorrectionTrips trips={correction.trips} />
                      </div>
                    </details>
                  ) : (
                    change
                  );
                },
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
                      cell: (order: Order) => {
                        if (order.status !== "draft") return null;
                        const correction = readCorrection(order.projected_delta);
                        // Never applied unseen: no readable change, no Apply.
                        if (!correction) return null;
                        return (
                          <ActionDialog
                            label="Apply"
                            variant="secondary"
                            className="staff-btn staff-btn-secondary staff-btn-small"
                            title="Apply this correction?"
                            description={`${order.driver_name ?? "Driver"}, ${payWeek(order.lagos_week_start)}: ${changeLine(correction)}`}
                            confirmLabel="Apply"
                            action={applyCorrectionAction}
                            hidden={{ order_id: order.id }}
                          >
                            <CorrectionTrips trips={correction.trips} />
                            <DialogField label="Reason">
                              <textarea name="reason" required minLength={3} maxLength={500} />
                            </DialogField>
                            {correction.addsPay ? (
                              <DialogField label="Extra pay can be paid from">
                                <input name="release_at" type="datetime-local" required />
                              </DialogField>
                            ) : null}
                          </ActionDialog>
                        );
                      },
                    },
                  ]
                : []),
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
