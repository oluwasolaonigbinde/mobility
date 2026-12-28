import type { Metadata } from "next";
import { DepartmentNames } from "@/components/staff/chips";
import { ListFoot } from "@/components/staff/list-foot";
import { DataTable, TableToolbar } from "@/components/staff/data-table";
import { Empty, Unavailable } from "@/components/staff/states";
import { adminValueFailure } from "@/lib/api/admin-read";
import { createApiClient } from "@/lib/api/client";
import { getSessionToken } from "@/lib/auth/session";
import { formatWhen } from "@/lib/format";
import { activityFilterOptions, adminActivity, adminActor } from "@/lib/status/admin";
import { lagosDayBounds } from "@/lib/staff/format";
import { NONE } from "@/lib/staff/none";
import { hrefWith, offsetOf } from "@/lib/staff/query";
import { DEPARTMENT_LABELS, DEPARTMENTS, isDepartment } from "@/lib/staff/workspaces";
import { administrationAccess } from "../../access";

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
  const offset = offsetOf(p.offset);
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
  const days = { from: from && p.from, to: to && p.to };
  const href = (next: number) =>
    hrefWith("/admin/administration/activity", {
      department,
      person,
      action,
      ...days,
      offset: next,
    });
  const filtered = Boolean(department || person || action || from || to);
  const choices = people.map((user) => ({ value: user.id, label: user.full_name }));
  // Someone older than the newest hundred, opened from their own page: still named here.
  if (person && !choices.some((choice) => choice.value === person))
    choices.unshift({ value: person, label: events?.items[0]?.actor_name ?? "This person" });
  return (
    <section aria-label="Activity">
      <TableToolbar
        label="Filter activity"
        autoApply
        filters={[
          {
            name: "person",
            label: "Person",
            value: person,
            narrow: true,
            options: [{ value: "", label: "Everyone" }, ...choices],
          },
          {
            name: "department",
            label: "Department",
            value: department,
            phone: "more",
            options: [
              { value: "", label: "All departments" },
              ...DEPARTMENTS.map((value) => ({ value, label: DEPARTMENT_LABELS[value] })),
            ],
          },
          {
            name: "action",
            label: "What",
            value: action,
            phone: "more",
            narrow: true,
            options: [{ value: "", label: "Everything" }, ...activityFilterOptions],
          },
        ]}
        dateRange={days}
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
                header: "What",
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
                    <DepartmentNames departments={event.actor_departments} />
                  ) : (
                    NONE
                  ),
              },
              {
                key: "when",
                header: "When",
                cell: (event) => (
                  <span className="text-muted staff-num">{formatWhen(event.created_at)}</span>
                ),
              },
            ]}
          />
        )}
        {events ? (
          <ListFoot total={events.total} limit={PAGE} offset={offset} hrefFor={href} />
        ) : null}
      </div>
    </section>
  );
}
