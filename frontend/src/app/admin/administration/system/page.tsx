import type { Metadata } from "next";
import { PortalIcon } from "@/components/brand/portal-icon";
import { ActionDialog, DialogField } from "@/components/staff/action-dialog";
import { Empty, Unavailable } from "@/components/staff/states";
import { Pagination } from "@/components/ui/pagination";
import { adminValueFailure } from "@/lib/api/admin-read";
import { createApiClient } from "@/lib/api/client";
import { getSessionToken } from "@/lib/auth/session";
import { formatDateTime } from "@/lib/format";
import { alertDetail, alertLabel } from "@/lib/payouts/automatic";
import { waitingFor } from "@/lib/staff/format";
import { hrefWith } from "@/lib/staff/query";
import { followUpAlertAction } from "../../alert-actions";
import { readDriver } from "../../entity-reads";
import { processTripAction } from "../../payouts/actions";
import { SearchSelect } from "../../search-select";
import { administrationAccess } from "../access";

export const metadata: Metadata = { title: "System" };
const BASE = "/admin/administration/system";

type Params = { driver_profile_id?: string; offset?: string };

export default async function SystemPage({ searchParams }: { searchParams: Promise<Params> }) {
  if (!(await administrationAccess("system.tools"))) return null;
  const p = await searchParams;
  const api = createApiClient(await getSessionToken());
  const offset = Math.max(0, Math.floor(Number(p.offset) || 0));
  const [alerts, trips, driver] = await Promise.all([
    api
      .GET("/api/v1/admin/payouts/automatic/alerts", {
        params: { query: { alert_status: "open", department: "super_admin", limit: 50 } },
      })
      .then(({ data }) => data)
      .catch(adminValueFailure),
    p.driver_profile_id
      ? api
          .GET("/api/v1/admin/payout-calculations", {
            params: { query: { driver_profile_id: p.driver_profile_id, limit: 25, offset } },
          })
          .then(({ data }) => data)
          .catch(adminValueFailure)
      : undefined,
    p.driver_profile_id
      ? readDriver(p.driver_profile_id)
          .then(({ data }) => data)
          .catch(adminValueFailure)
      : undefined,
  ]);
  const href = (next: number) =>
    hrefWith(BASE, { driver_profile_id: p.driver_profile_id, offset: next });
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
                <div>
                  <ActionDialog
                    label="Mark followed up"
                    variant="secondary"
                    title="Mark followed up"
                    confirmLabel="Mark followed up"
                    action={followUpAlertAction}
                    hidden={{ alert_id: alert.id }}
                  >
                    <DialogField label="What was done">
                      <textarea name="note" required minLength={3} maxLength={500} rows={3} />
                    </DialogField>
                  </ActionDialog>
                </div>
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
            <Unavailable retryHref={href(offset)} />
          ) : !trips.items.length ? (
            <Empty>No calculated trips for this driver.</Empty>
          ) : (
            <ul className="staff-list border-edge border-t">
              {trips.items.map((trip) => (
                <li key={trip.id} className="staff-row">
                  <span className="staff-row-icon" data-tone="quiet" aria-hidden="true">
                    <PortalIcon name="refresh" />
                  </span>
                  <span className="staff-row-title">{trip.campaign_name}</span>
                  <span className="staff-row-detail">{formatDateTime(trip.trip_started_at)}</span>
                  <span className="staff-row-side">
                    <ActionDialog
                      label="Recalculate"
                      variant="secondary"
                      title="Recalculate this trip?"
                      description={`${formatDateTime(trip.trip_started_at)} · ${trip.campaign_name}`}
                      confirmLabel="Recalculate"
                      action={processTripAction}
                      hidden={{ trip_id: trip.trip_session_id }}
                    />
                  </span>
                </li>
              ))}
            </ul>
          )
        ) : null}
        {trips ? (
          <div className="px-4 pb-4 sm:px-6">
            <Pagination total={trips.total} limit={25} offset={offset} hrefFor={href} />
          </div>
        ) : null}
      </section>
    </>
  );
}
