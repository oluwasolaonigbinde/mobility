import type { Metadata } from "next";
import Link from "next/link";
import { PortalIcon } from "@/components/brand/portal-icon";
import { Empty, Unavailable } from "@/components/staff/states";
import { Pagination } from "@/components/ui/pagination";
import { adminValueFailure } from "@/lib/api/admin-read";
import { createApiClient } from "@/lib/api/client";
import { getSessionToken } from "@/lib/auth/session";
import { completePages } from "@/lib/complete-pages";
import { formatDateTime } from "@/lib/format";
import { alertDetail, alertLabel } from "@/lib/payouts/automatic";
import { waitingFor } from "@/lib/staff/format";
import { readDriver } from "../../entity-reads";
import { HubDrawer } from "../../hub-drawer";
import { ResolveAlertForm } from "../../payouts/automatic/controls";
import { ProcessTripForm } from "../../payouts/process-trip-form";
import { SearchSelect } from "../../search-select";
import { worklistHref } from "../../worklist-reads";
import { administrationAccess } from "../access";

export const metadata: Metadata = { title: "System" };
const BASE = "/admin/administration/system";

type Params = { driver_profile_id?: string; offset?: string; trip?: string };

export default async function SystemPage({ searchParams }: { searchParams: Promise<Params> }) {
  if (!(await administrationAccess("system.tools"))) return null;
  const p = await searchParams;
  const api = createApiClient(await getSessionToken());
  const offset = Math.max(0, Math.floor(Number(p.offset) || 0));
  const readTrips = (from: number, limit = 25) =>
    api.GET("/api/v1/admin/payout-calculations", {
      params: { query: { driver_profile_id: p.driver_profile_id!, limit, offset: from } },
    });
  const [alerts, trips, all, driver] = await Promise.all([
    api
      .GET("/api/v1/admin/payouts/automatic/alerts", {
        params: { query: { alert_status: "open", department: "super_admin", limit: 50 } },
      })
      .then(({ data }) => data)
      .catch(adminValueFailure),
    p.driver_profile_id
      ? readTrips(offset)
          .then(({ data }) => data)
          .catch(adminValueFailure)
      : undefined,
    p.driver_profile_id && p.trip
      ? completePages((next) => readTrips(next, 100)).catch(adminValueFailure)
      : undefined,
    p.driver_profile_id
      ? readDriver(p.driver_profile_id)
          .then(({ data }) => data)
          .catch(adminValueFailure)
      : undefined,
  ]);
  const selected = all?.find(
    (row) => row.trip_session_id === p.trip && row.driver_profile_id === p.driver_profile_id,
  );
  const href = (changes: { offset?: string; trip?: string }) => worklistHref(BASE, p, changes);
  const now = new Date();

  return (
    <>
      <section aria-labelledby="health-title" className="staff-surface">
        <div className="staff-panel-head">
          <h2 id="health-title">System health alerts</h2>
        </div>
        {!alerts ? (
          <Unavailable retryHref={BASE} />
        ) : !alerts.items.length ? (
          <Empty>No open alerts.</Empty>
        ) : (
          <ul className="staff-list">
            {alerts.items.map((alert) => (
              <li key={alert.id} className="grid gap-3 px-4 py-4 sm:px-6">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <p className="font-semibold">{alertDetail(alert) ?? alertLabel(alert.kind)}</p>
                    <p className="text-muted text-[0.8125rem]">{alertLabel(alert.kind)}</p>
                  </div>
                  <span className="staff-row-wait">
                    <PortalIcon name="clock" />
                    {waitingFor(alert.created_at, now)}
                  </span>
                </div>
                <details className="text-sm">
                  <summary className="staff-link cursor-pointer">Record follow-up</summary>
                  <div className="mt-3 max-w-md">
                    <ResolveAlertForm alertId={alert.id} />
                  </div>
                </details>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-labelledby="recalculate-title" className="staff-surface staff-section">
        <div className="staff-panel-head">
          <h2 id="recalculate-title">Recalculate a trip</h2>
        </div>
        <form className="staff-form sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end">
          <SearchSelect
            kind="driver_any"
            name="driver_profile_id"
            label="Driver"
            initial={
              driver
                ? {
                    id: driver.id,
                    label: driver.full_name,
                    detail: `${driver.email} · ${driver.service_city ?? "No city"}`,
                  }
                : undefined
            }
          />
          <button type="submit" className="staff-btn staff-btn-secondary">
            Show trips
          </button>
        </form>
        {p.driver_profile_id ? (
          !trips ? (
            <Unavailable retryHref={href({})} />
          ) : !trips.items.length ? (
            <Empty>No calculated trips for this driver.</Empty>
          ) : (
            <ul className="staff-list border-edge border-t">
              {trips.items.map((trip) => (
                <li key={trip.id}>
                  <Link className="staff-row" href={href({ trip: trip.trip_session_id })}>
                    <span className="staff-row-icon" data-tone="quiet" aria-hidden="true">
                      <PortalIcon name="refresh" />
                    </span>
                    <span className="staff-row-title">{trip.campaign_name}</span>
                    <span className="staff-row-detail">{formatDateTime(trip.trip_started_at)}</span>
                  </Link>
                </li>
              ))}
            </ul>
          )
        ) : null}
        {trips ? (
          <div className="px-4 pb-4 sm:px-6">
            <Pagination
              total={trips.total}
              limit={25}
              offset={offset}
              hrefFor={(next) => href({ offset: String(next), trip: undefined })}
            />
          </div>
        ) : null}
      </section>

      {p.trip ? (
        <HubDrawer title="Recalculate this trip" closeHref={href({ trip: undefined })}>
          {!all ? (
            <Unavailable retryHref={href({})} />
          ) : !selected ? (
            <p>Trip not found for this driver.</p>
          ) : (
            <>
              <p className="mb-4">
                {formatDateTime(selected.trip_started_at)} · {selected.campaign_name}
              </p>
              <ProcessTripForm tripId={selected.trip_session_id} />
            </>
          )}
        </HubDrawer>
      ) : null}
    </>
  );
}
