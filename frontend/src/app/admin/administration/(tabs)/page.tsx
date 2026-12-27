import type { Metadata } from "next";
import Link from "next/link";
import { DepartmentNames, StatusChip } from "@/components/staff/chips";
import { ListFoot } from "@/components/staff/list-foot";
import { DataTable, TableToolbar } from "@/components/staff/data-table";
import { Empty, Unavailable } from "@/components/staff/states";
import { adminValueFailure } from "@/lib/api/admin-read";
import { createApiClient } from "@/lib/api/client";
import { getSessionToken } from "@/lib/auth/session";
import { hrefWith, noMatch, offsetOf, searchOf } from "@/lib/staff/query";
import { DEPARTMENT_LABELS, DEPARTMENTS, isDepartment } from "@/lib/staff/workspaces";
import { administrationAccess } from "../access";

export const metadata: Metadata = { title: "Staff" };
const PAGE = 25;
const STATUSES = [
  { value: "active", label: "Active" },
  { value: "invited", label: "Invited" },
  { value: "suspended", label: "Suspended" },
  { value: "disabled", label: "Turned off" },
] as const;

export default async function StaffPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string; department?: string; status?: string; offset?: string }>;
}) {
  if (!(await administrationAccess("staff.manage"))) return null;
  const p = await searchParams;
  const q = searchOf(p.q);
  const department = isDepartment(p.department) ? p.department : undefined;
  const status = STATUSES.find((item) => item.value === p.status)?.value;
  const offset = offsetOf(p.offset);
  const data = await createApiClient(await getSessionToken())
    .GET("/api/v1/admin/users", {
      params: { query: { role: "admin", q, department, status, limit: PAGE, offset } },
    })
    .then(({ data }) => data)
    .catch(adminValueFailure);
  const href = (next: number) =>
    hrefWith("/admin/administration", { q, department, status, offset: next });
  const filtered = Boolean(q || department || status);
  return (
    <section aria-label="Staff">
      <TableToolbar
        label="Find staff"
        q={q ?? ""}
        searchLabel="Name or email"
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
            name: "status",
            label: "Status",
            value: status,
            options: [{ value: "", label: "All" }, ...STATUSES],
          },
        ]}
        clearHref={filtered ? "/admin/administration" : undefined}
      />
      <div className="staff-surface">
        {!data ? (
          <Unavailable what="staff" retryHref={href(offset)} />
        ) : (
          <DataTable
            caption="Staff logins"
            rows={data.items}
            rowKey={(user) => user.id}
            stack="rows"
            empty={
              <Empty>
                {q ? noMatch(q) : filtered ? "No staff match." : "No staff logins yet."}
              </Empty>
            }
            columns={[
              {
                key: "name",
                header: "Name",
                cell: (user) => (
                  <>
                    <Link
                      href={`/admin/administration/staff/${user.id}`}
                      className="staff-row-link"
                    >
                      {user.full_name}
                    </Link>
                    <span className="staff-sub break-all">{user.email}</span>
                  </>
                ),
              },
              {
                key: "departments",
                header: "Departments",
                cell: (user) => <DepartmentNames departments={user.staff_departments} />,
              },
              {
                key: "status",
                header: "Status",
                phone: "amount",
                cell: (user) => (
                  <span className={user.status === "active" ? "max-sm:hidden" : undefined}>
                    <StatusChip status={user.status} />
                  </span>
                ),
              },
            ]}
          />
        )}
        {data ? <ListFoot total={data.total} limit={PAGE} offset={offset} hrefFor={href} /> : null}
      </div>
    </section>
  );
}
