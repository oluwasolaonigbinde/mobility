import type { Metadata } from "next";
import Link from "next/link";
import { ActionDialog, DialogField } from "@/components/staff/action-dialog";
import { DataTable } from "@/components/staff/data-table";
import { Empty, Unavailable } from "@/components/staff/states";
import { Pagination } from "@/components/ui/pagination";
import { adminValueFailure } from "@/lib/api/admin-read";
import { createApiClient } from "@/lib/api/client";
import { getSessionToken } from "@/lib/auth/session";
import { alertLabel } from "@/lib/payouts/automatic";
import { requireStaff } from "@/lib/staff/access";
import { shortDay, waitingFor } from "@/lib/staff/format";
import { NONE } from "@/lib/staff/none";
import { readQuietTrips } from "@/lib/staff/trips";
import { followUpAlertAction } from "../alert-actions";
import { trackingAlert } from "../work-queue";

export const metadata: Metadata = { title: "Tracking" };

const PAGE = 25;
/** The most open alerts one read returns (the API's largest page). */
const ALERTS = 100;

export default async function TrackingPage({
  searchParams,
}: {
  searchParams: Promise<{ offset?: string }>;
}) {
  const access = await requireStaff();
  const params = await searchParams;
  const offset = Math.max(0, Math.floor(Number(params.offset) || 0));
  const hrefFor = (next: number) => (next ? `/admin/tracking?offset=${next}` : "/admin/tracking");
  const api = createApiClient(await getSessionToken());
  const canResolve = access.can("campaigns.operate");
  // The trips not reporting come from the trips read itself: they stay listed while they
  // are quiet, whether or not an alert about them is still open.
  const [alerts, quiet] = await Promise.all([
    api
      .GET("/api/v1/admin/payouts/automatic/alerts", {
        params: {
          query: {
            alert_status: "open",
            department: "operations",
            oldest_first: true,
            limit: ALERTS,
          },
        },
      })
      .then(({ data }) => data)
      .catch(adminValueFailure),
    readQuietTrips(api, PAGE, offset).catch(adminValueFailure),
  ]);
  const now = new Date();
  const shown = alerts?.items.length ?? 0;
  const quietAlert = alerts?.items.find((alert) => alert.list === "trips_not_reporting");
  const others = (alerts?.items ?? []).filter((alert) => alert !== quietAlert);
  const resolve = (alertId: string) =>
    canResolve ? (
      <ActionDialog
        label="Mark followed up"
        variant="secondary"
        title="Mark followed up"
        confirmLabel="Mark followed up"
        action={followUpAlertAction}
        hidden={{ alert_id: alertId }}
      >
        <DialogField label="What did you do about it?">
          <textarea name="note" required minLength={3} maxLength={500} />
        </DialogField>
      </ActionDialog>
    ) : null;

  return (
    <>
      <header className="staff-head">
        <h1>Tracking</h1>
      </header>
      {!alerts && !quiet ? (
        <Unavailable retryHref={hrefFor(offset)} />
      ) : (
        <div className="grid gap-6">
          {/* Two measures on one page: open alerts, and the trips quiet right now. */}
          <p className="staff-note staff-surface">
            An alert stays open until someone marks it followed up. The trips table lists every trip
            not reporting its location now, whether or not an alert names it.
          </p>
          {!alerts ? (
            <Unavailable retryHref={hrefFor(offset)}>Couldn&apos;t load alerts</Unavailable>
          ) : alerts.total > shown ? (
            <p className="staff-note staff-surface">
              Showing the oldest {shown} of {alerts.total} alerts.
            </p>
          ) : null}
          {others.map((alert) => {
            const words = trackingAlert(alert);
            return (
              <section
                key={alert.id}
                className="staff-surface"
                aria-label={words?.name ?? alertLabel(alert.kind)}
              >
                <div className="staff-panel-head">
                  <div className="min-w-0">
                    <h2>{words?.name ?? alertLabel(alert.kind)}</h2>
                    <p className="text-muted text-sm">
                      Raised {waitingFor(alert.created_at, now)?.toLowerCase()} ago
                    </p>
                  </div>
                  {resolve(alert.id)}
                </div>
                {words?.reason ? <p className="staff-note">{words.reason}</p> : null}
              </section>
            );
          })}
          <section className="staff-surface" aria-label="Trips not reporting">
            <div className="staff-panel-head">
              <div className="min-w-0">
                <h2>Trips not reporting</h2>
                {quietAlert ? (
                  <p className="text-muted text-sm">
                    {trackingAlert(quietAlert)?.name ?? alertLabel(quietAlert.kind)} · raised{" "}
                    {waitingFor(quietAlert.created_at, now)?.toLowerCase()} ago
                  </p>
                ) : null}
              </div>
              {quietAlert ? resolve(quietAlert.id) : null}
            </div>
            {!quiet ? (
              <Unavailable retryHref={hrefFor(offset)} />
            ) : (
              <>
                <DataTable
                  caption="Trips not reporting"
                  rows={quiet.items}
                  rowKey={(trip) => trip.id}
                  stack="rows"
                  empty={<Empty>Every trip is reporting its location.</Empty>}
                  columns={[
                    {
                      key: "driver",
                      header: "Driver",
                      cell: (trip) => (
                        <Link
                          href={`/admin/drivers/${trip.driver_profile_id}?tab=trips`}
                          className="staff-row-link"
                        >
                          {trip.driver_name ?? "Driver"}
                        </Link>
                      ),
                    },
                    { key: "car", header: "Car", cell: (trip) => trip.vehicle_plate ?? NONE },
                    {
                      key: "campaign",
                      header: "Campaign",
                      cell: (trip) => (
                        <Link href={`/admin/campaigns/${trip.campaign_id}`} className="staff-link">
                          {trip.campaign_name ?? "Campaign"}
                        </Link>
                      ),
                    },
                    {
                      key: "started",
                      header: "Started",
                      cell: (trip) =>
                        trip.started_at ? (
                          <>
                            <span className="sm:hidden">Started </span>
                            {shortDay(trip.started_at)}
                          </>
                        ) : (
                          NONE
                        ),
                    },
                    {
                      key: "last",
                      header: "Last location",
                      cell: (trip) => (
                        <>
                          <span className="sm:hidden">Last location </span>
                          {trip.last_location_at
                            ? `${waitingFor(trip.last_location_at, now)} ago`
                            : "None"}
                        </>
                      ),
                    },
                  ]}
                />
                <div className="px-4 pb-4 sm:px-6">
                  <Pagination total={quiet.total} limit={PAGE} offset={offset} hrefFor={hrefFor} />
                </div>
              </>
            )}
          </section>
        </div>
      )}
    </>
  );
}
