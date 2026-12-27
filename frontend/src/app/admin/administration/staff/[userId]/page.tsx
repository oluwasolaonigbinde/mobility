import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { DepartmentChips, StatusChip } from "@/components/staff/chips";
import { DataTable } from "@/components/staff/data-table";
import { RecordHeader } from "@/components/staff/record-header";
import { Empty, Unavailable } from "@/components/staff/states";
import { adminValueFailure } from "@/lib/api/admin-read";
import { createApiClient } from "@/lib/api/client";
import { ApiError } from "@/lib/api/errors";
import { getSessionToken } from "@/lib/auth/session";
import { formatDateTime } from "@/lib/format";
import { adminActivity } from "@/lib/status/admin";
import { backFallback } from "@/lib/staff/back-trail";
import { isDepartment } from "@/lib/staff/workspaces";
import { UserStatusMenu } from "../../../users/user-status-menu";
import { administrationAccess } from "../../access";
import { DepartmentsForm } from "./departments-form";
import { TemporaryPassword } from "./temporary-password";

export const metadata: Metadata = { title: "Staff member" };

export default async function StaffMemberPage({ params }: { params: Promise<{ userId: string }> }) {
  const access = await administrationAccess("staff.manage");
  if (!access) return null;
  const { userId } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(userId)) notFound();
  const api = createApiClient(await getSessionToken());
  const [member, activity] = await Promise.all([
    api
      .GET("/api/v1/admin/users/{user_id}", { params: { path: { user_id: userId } } })
      .then(({ data }) => data)
      .catch((error: unknown) => {
        if (error instanceof ApiError && error.status === 404) notFound();
        return adminValueFailure(error);
      }),
    access.can("audit.read_all")
      ? api
          .GET("/api/v1/admin/audit-events", {
            params: { query: { actor_user_id: userId, limit: 10 } },
          })
          .then(({ data }) => data?.items)
          .catch(adminValueFailure)
      : undefined,
  ]);
  const retry = `/admin/administration/staff/${userId}`;
  if (!member) return <Unavailable what="this person" retryHref={retry} />;
  if (member.role !== "admin") notFound();
  const self = member.id === access.me.user.id;
  return (
    <>
      <RecordHeader
        heading="h2"
        back={backFallback("staff", access.departments)}
        title={member.full_name}
        status={<StatusChip status={member.status} />}
      />
      <div className="staff-grid-wide">
        <div className="grid gap-6">
          <section className="staff-surface" aria-labelledby="departments-title">
            <div className="staff-panel-head">
              <h2 id="departments-title">Departments</h2>
            </div>
            {member.can_change_departments ? (
              <DepartmentsForm
                userId={member.id}
                name={member.full_name}
                current={member.staff_departments.filter(isDepartment)}
              />
            ) : (
              <div className="staff-form">
                <DepartmentChips departments={member.staff_departments} />
                <p className="text-muted text-sm">
                  {self
                    ? "You can't change your own departments."
                    : "Another Super Admin must exist before this one can change."}
                </p>
              </div>
            )}
          </section>
          {access.can("audit.read_all") ? (
            <section className="staff-surface" aria-labelledby="activity-title">
              <div className="staff-panel-head">
                <h2 id="activity-title">Recent activity</h2>
              </div>
              {!activity ? (
                <Unavailable what="the activity" retryHref={retry} />
              ) : (
                <DataTable
                  caption="Recent activity"
                  stack="compact"
                  rows={activity}
                  rowKey={(event) => event.id}
                  empty={<Empty>No activity yet.</Empty>}
                  columns={[
                    {
                      key: "what",
                      header: "Activity",
                      cell: (event) => adminActivity(event.action),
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
            </section>
          ) : null}
        </div>
        <section className="staff-surface" aria-labelledby="login-title">
          <div className="staff-panel-head">
            <h2 id="login-title">Login</h2>
          </div>
          <dl className="staff-dl staff-dl-stack">
            <dt>Email</dt>
            <dd className="[overflow-wrap:anywhere]">{member.email}</dd>
            <dt>Phone</dt>
            <dd>{member.phone ?? "Not given"}</dd>
          </dl>
          {member.can_set_temporary_password ? (
            <div className="border-edge border-t px-4 py-4 sm:px-6">
              <TemporaryPassword userId={member.id} name={member.full_name} />
            </div>
          ) : null}
          {member.can_change_status ? (
            <div className="border-edge border-t px-4 py-4 sm:px-6">
              <UserStatusMenu
                userId={member.id}
                userLabel={member.full_name}
                status={member.status}
                role="admin"
                buttonClassName={`staff-btn ${member.status === "active" ? "staff-btn-danger" : "staff-btn-secondary"}`}
              />
            </div>
          ) : null}
        </section>
      </div>
    </>
  );
}
