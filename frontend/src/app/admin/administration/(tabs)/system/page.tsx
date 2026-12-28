import type { Metadata } from "next";
import { ActionDialog, DialogField } from "@/components/staff/action-dialog";
import { DataTable } from "@/components/staff/data-table";
import { ListFoot } from "@/components/staff/list-foot";
import { Empty, Unavailable } from "@/components/staff/states";
import { adminValueFailure } from "@/lib/api/admin-read";
import { createApiClient } from "@/lib/api/client";
import { getSessionToken } from "@/lib/auth/session";
import { systemAlertWords } from "@/lib/payouts/automatic";
import { shortDay } from "@/lib/staff/format";
import { hrefWith, offsetOf } from "@/lib/staff/query";
import { followUpAlertAction } from "../../../alert-actions";
import { administrationAccess } from "../../access";

export const metadata: Metadata = { title: "System" };
const BASE = "/admin/administration/system";

type Params = { alerts_offset?: string };
const ALERTS = 50;

export default async function SystemPage({ searchParams }: { searchParams: Promise<Params> }) {
  if (!(await administrationAccess("system.tools"))) return null;
  const p = await searchParams;
  const api = createApiClient(await getSessionToken());
  const alertsOffset = offsetOf(p.alerts_offset);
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
  const alertsHref = (next: number) => hrefWith(BASE, { alerts_offset: next });

  return (
    <section aria-label="System health alerts" className="staff-surface">
      {!alerts ? (
        <Unavailable what="alerts" retryHref={alertsHref(alertsOffset)} />
      ) : (
        <>
          <DataTable
            caption="System health alerts"
            rows={alerts.items}
            rowKey={(alert) => alert.id}
            stack="rows"
            empty={<Empty>No alerts.</Empty>}
            columns={[
              {
                key: "what",
                header: "What",
                cell: (alert) => {
                  const { problem, advice } = systemAlertWords(alert);
                  return (
                    <>
                      <p className="font-semibold">{problem}</p>
                      {advice ? <p className="mt-0.5 font-normal">{advice}</p> : null}
                    </>
                  );
                },
              },
              {
                key: "since",
                header: "Since",
                cell: (alert) => (
                  <span className="staff-num">
                    <span className="sm:hidden">Since </span>
                    {shortDay(alert.created_at)}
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
          <ListFoot
            total={alerts.total}
            limit={ALERTS}
            offset={alertsOffset}
            hrefFor={alertsHref}
          />
        </>
      )}
    </section>
  );
}
