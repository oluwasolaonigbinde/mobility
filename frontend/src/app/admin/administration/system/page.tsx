import type { Metadata } from "next";
import { PortalIcon } from "@/components/brand/portal-icon";
import { ActionDialog, DialogField } from "@/components/staff/action-dialog";
import { DataTable } from "@/components/staff/data-table";
import { Empty, Unavailable } from "@/components/staff/states";
import { Pagination } from "@/components/ui/pagination";
import { adminValueFailure } from "@/lib/api/admin-read";
import { createApiClient } from "@/lib/api/client";
import { getSessionToken } from "@/lib/auth/session";
import { formatDateTime } from "@/lib/format";
import { alertDetail, alertLabel } from "@/lib/payouts/automatic";
import { shortDay, waitingFor } from "@/lib/staff/format";
import { hrefWith } from "@/lib/staff/query";
import { followUpAlertAction } from "../../alert-actions";
import { readDriver } from "../../entity-reads";
import { processTripAction } from "../../payouts/actions";
import { SearchSelect } from "../../search-select";
import { administrationAccess } from "../access";

export const metadata: Metadata = { title: "System" };
const BASE = "/admin/administration/system";

type Params = { driver_profile_id?: string; offset?: string; alerts_offset?: string };
const ALERTS = 50;

export default async function SystemPage({ searchParams }: { searchParams: Promise<Params> }) {
  if (!(await administrationAccess("system.tools"))) return null;
  const p = await searchParams;
  const api = createApiClient(await getSessionToken());
  const offset = Math.max(0, Math.floor(Number(p.offset) || 0));
  const alertsOffset = Math.max(0, Math.floor(Number(p.alerts_offset) || 0));
  const [alerts, trips, driver] = await Promise.all([
    api
      .GET("/api/v1/admin/payouts/automatic/alerts", {
        params: {
          query: {
            alert_status: "open",
            department: "super_admin",
            limit: ALERTS,
            offset: alertsOffset,
          },
        },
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
    hrefWith(BASE, {
      driver_profile_id: p.driver_profile_id,
      offset: next,
      alerts_offset: alertsOffset || undefined,
    });
  // Each list pages on its own: the alerts' page keeps the trips' place, and the other way.
  const alertsHref = (next: number) =>
    hrefWith(BASE, {
      driver_profile_id: p.driver_profile_id,
      offset: offset || undefined,
      alerts_offset: next || undefined,
    });
  const now = new Date();

  return (
    <>
      <section aria-labelledby="health-title" className="staff-surface">
        <div className="staff-panel-head">
          <h2 id="health-title">System health alerts</h2>
        </div>
        {!alerts ? (
          <Unavailable retryHref={alertsHref(alertsOffset)} />
        ) : (
          <>
            <DataTable
              caption="System health alerts"
              rows={alerts.items}
              rowKey={(alert) => alert.id}
              stack="rows"
              empty={<Empty>No open alerts.</Empty>}
              columns={[
                {
                  key: "what",
                  header: "What",
                  cell: (alert) => (
                    <span className="grid">
                      <span className="font-semibold">
                        {alertDetail(alert) ?? alertLabel(alert.kind)}
                      </span>
                      <span className="staff-sub">{alertLabel(alert.kind)}</span>
                    </span>
                  ),
                },
                {
                  key: "since",
                  header: "Since",
                  cell: (alert) => (
                    <span className="staff-num">
                      <span className="sm:hidden">Since </span>
                      {shortDay(alert.created_at)}
                      <span className="staff-sub">{waitingFor(alert.created_at, now)}</span>
                    </span>
                  ),
                },
                {
                  key: "action",
                  header: "Action",
                  align: "end",
                  cell: (alert) => (
                    <ActionDialog
                      label="Mark followed up"
                      variant="secondary"
                      className="staff-btn staff-btn-secondary staff-btn-small"
                      title="Mark followed up"
                      confirmLabel="Mark followed up"
                      action={followUpAlertAction}
                      hidden={{ alert_id: alert.id }}
                    >
                      <DialogField label="What was done">
                        <textarea name="note" required minLength={3} maxLength={500} rows={3} />
                      </DialogField>
                    </ActionDialog>
                  ),
                },
              ]}
            />
            <div className="px-4 pb-4 sm:px-6">
              <Pagination
                total={alerts.total}
                limit={ALERTS}
                offset={alertsOffset}
                hrefFor={alertsHref}
              />
            </div>
          </>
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
