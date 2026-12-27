import type { Metadata } from "next";
import { DepartmentChips } from "@/components/staff/chips";
import { DataTable, TableToolbar } from "@/components/staff/data-table";
import { Empty, Unavailable } from "@/components/staff/states";
import { Pagination } from "@/components/ui/pagination";
import { adminValueFailure } from "@/lib/api/admin-read";
import { createApiClient } from "@/lib/api/client";
import { getSessionToken } from "@/lib/auth/session";
import { formatDateTime } from "@/lib/format";
import { activityFilterOptions, adminActivity, adminActor } from "@/lib/status/admin";
import { lagosDayBounds } from "@/lib/staff/format";
import { DEPARTMENT_LABELS, DEPARTMENTS, isDepartment } from "@/lib/staff/workspaces";
import { administrationAccess } from "../access";

export const metadata: Metadata = { title: "Activity" };
const PAGE = 50;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Params = {
  department?: string;
  person?: string;
  action?: string;
  from?: string;
  to?: string;
  offset?: string;
};

export default async function ActivityPage({ searchParams }: { searchParams: Promise<Params> }) {
  if (!(await administrationAccess("audit.read_all"))) return null;
  const p = await searchParams;
  const department = isDepartment(p.department) ? p.department : undefined;
  const person = p.person && UUID.test(p.person) ? p.person : undefined;
  const action = activityFilterOptions.some((option) => option.value === p.action)
    ? p.action
    : undefined;
  const from = lagosDayBounds(p.from);
  const to = lagosDayBounds(p.to);
  const offset = Math.max(0, Math.floor(Number(p.offset) || 0));
  const api = createApiClient(await getSessionToken());
  const [events, people] = await Promise.all([
    api
      .GET("/api/v1/admin/audit-events", {
        params: {
          query: {
            limit: PAGE,
            offset,
            department,
            actor_user_id: person,
            action,
            created_from: from?.start,
            created_to: to?.end,
          },
        },
      })
      .then(({ data }) => data)
      .catch(adminValueFailure),
    api
      .GET("/api/v1/admin/users", { params: { query: { role: "admin", limit: 100 } } })
      .then(({ data }) => data?.items ?? [])
      .catch(() => []),
  ]);
  const kept = {
    ...(department ? { department } : {}),
    ...(person ? { person } : {}),
    ...(action ? { action } : {}),
    ...(from ? { from: p.from! } : {}),
    ...(to ? { to: p.to! } : {}),
  };
  const href = (next: number) => {
    const query = new URLSearchParams(kept);
    if (next) query.set("offset", String(next));
    return query.size
      ? `/admin/administration/activity?${query}`
      : "/admin/administration/activity";
  };
  const filtered = Object.keys(kept).length > 0;
  return (
    <section aria-label="Activity">
      <TableToolbar
        label="Filter activity"
        autoApply
        filters={[
          {
            name: "department",
            label: "Department",
            value: department,
            options: [
              { value: "", label: "All departments" },
              ...DEPARTMENTS.map((value) => ({ value, label: DEPARTMENT_LABELS[value] })),
            ],
          },
          {
            name: "person",
            label: "Person",
            value: person,
            options: [
              { value: "", label: "Everyone" },
              ...people.map((user) => ({ value: user.id, label: user.full_name })),
            ],
          },
          {
            name: "action",
            label: "Activity",
            value: action,
            options: [{ value: "", label: "All activity" }, ...activityFilterOptions],
          },
        ]}
        dateRange={{ from: from ? p.from : undefined, to: to ? p.to : undefined }}
        clearHref={filtered ? "/admin/administration/activity" : undefined}
      />
      <div className="staff-surface">
        {!events ? (
          <Unavailable what="the activity" retryHref={href(offset)} />
        ) : (
          <DataTable
            caption="Activity"
            stack="compact"
            rows={events.items}
            rowKey={(event) => event.id}
            empty={<Empty>{filtered ? "No activity matches." : "No activity yet."}</Empty>}
            columns={[
              {
                key: "what",
                header: "Activity",
                cell: (event) => <span className="font-medium">{adminActivity(event.action)}</span>,
              },
              {
                key: "who",
                header: "By",
                cell: (event) => adminActor(event.actor_email, event.actor_name),
              },
              {
                key: "departments",
                header: "Department",
                cell: (event) =>
                  event.actor_departments?.length ? (
                    <DepartmentChips departments={event.actor_departments} />
                  ) : (
                    <span className="text-muted max-sm:hidden">—</span>
                  ),
              },
              {
                key: "when",
                header: "When",
                cell: (event) => (
                  <span className="text-muted whitespace-nowrap">
                    {formatDateTime(event.created_at)}
                  </span>
                ),
              },
            ]}
          />
        )}
      </div>
      {events ? (
        <Pagination total={events.total} limit={PAGE} offset={offset} hrefFor={href} />
      ) : null}
    </section>
  );
}
