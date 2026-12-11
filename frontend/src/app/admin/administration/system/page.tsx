import type { Metadata } from "next";
import { ActionDialog, DialogField } from "@/components/staff/action-dialog";
import { DataTable } from "@/components/staff/data-table";
import { Empty, Unavailable } from "@/components/staff/states";
import { Pagination } from "@/components/ui/pagination";
import { adminValueFailure } from "@/lib/api/admin-read";
import { createApiClient } from "@/lib/api/client";
import { getSessionToken } from "@/lib/auth/session";
import { alertDetail, alertLabel } from "@/lib/payouts/automatic";
import { shortDay, waitingFor } from "@/lib/staff/format";
import { hrefWith } from "@/lib/staff/query";
import { followUpAlertAction } from "../../alert-actions";
import { administrationAccess } from "../access";

export const metadata: Metadata = { title: "System" };
const BASE = "/admin/administration/system";

type Params = { alerts_offset?: string };
const ALERTS = 50;

export default async function SystemPage({ searchParams }: { searchParams: Promise<Params> }) {
  if (!(await administrationAccess("system.tools"))) return null;
  const p = await searchParams;
  const api = createApiClient(await getSessionToken());
  const alertsOffset = Math.max(0, Math.floor(Number(p.alerts_offset) || 0));
  const alerts = await api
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
    .catch(adminValueFailure);
  const alertsHref = (next: number) => hrefWith(BASE, { alerts_offset: next || undefined });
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
    </>
  );
}
