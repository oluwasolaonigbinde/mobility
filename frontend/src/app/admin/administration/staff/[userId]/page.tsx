import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { DepartmentNames, StatusChip } from "@/components/staff/chips";
import { MailLink, PhoneLink } from "@/components/staff/contact-links";
import { RecordHeader } from "@/components/staff/record-header";
import { RecordUnavailable } from "@/components/staff/record-unavailable";
import { Empty, Unavailable } from "@/components/staff/states";
import { adminValueFailure } from "@/lib/api/admin-read";
import { createApiClient } from "@/lib/api/client";
import { ApiError } from "@/lib/api/errors";
import { getSessionToken } from "@/lib/auth/session";
import { formatWhen } from "@/lib/format";
import { adminActivity } from "@/lib/status/admin";
import { backFallback } from "@/lib/staff/back-trail";
import { NOT_GIVEN } from "@/lib/staff/none";
import { isDepartment } from "@/lib/staff/workspaces";
import { UserStatusMenu } from "../../../users/user-status-menu";
import { administrationAccess } from "../../access";
import { DepartmentsForm } from "./departments-form";
import { TemporaryPassword } from "./temporary-password";

export const metadata: Metadata = { title: "Staff member" };
/** Their latest activity here; the rest is one press away. */
const LATEST = 5;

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
            params: { query: { actor_user_id: userId, limit: LATEST } },
          })
          .then(({ data }) => data)
          .catch(adminValueFailure)
      : undefined,
  ]);
  const retry = `/admin/administration/staff/${userId}`;
  const back = backFallback("staff", access.departments);
  if (!member)
    return (
      <RecordUnavailable
        back={back}
        title="Staff member"
        what="this staff member"
        retryHref={retry}
      />
    );
  if (member.role !== "admin") notFound();
  const self = member.id === access.me.user.id;
  return (
    <>
      <RecordHeader
        back={back}
        title={member.full_name}
        status={member.status === "active" ? undefined : <StatusChip status={member.status} />}
      />
      {/* On a phone the login comes before the activity: its buttons are why people come. */}
      <div className="staff-grid-wide lg:grid-rows-[auto_1fr]">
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
              <DepartmentNames departments={member.staff_departments} />
              <p className="text-muted text-sm">
                {self
                  ? "You can't change your own departments."
                  : "Another Super Admin must exist before this one can change."}
              </p>
            </div>
          )}
        </section>
        <section className="staff-surface lg:row-span-2" aria-labelledby="login-title">
          <div className="staff-panel-head">
            <h2 id="login-title">Login</h2>
          </div>
          <dl className="staff-dl staff-dl-stack">
            <dt>Email</dt>
            <dd>
              <MailLink address={member.email} />
            </dd>
            <dt>Phone</dt>
            <dd>{member.phone ? <PhoneLink number={member.phone} /> : NOT_GIVEN}</dd>
          </dl>
          <div className="staff-section-actions">
            {member.can_set_temporary_password ? (
              <TemporaryPassword userId={member.id} name={member.full_name} />
            ) : null}
            {member.can_change_status ? (
              <UserStatusMenu userId={member.id} name={member.full_name} status={member.status} />
            ) : null}
          </div>
        </section>
        {access.can("audit.read_all") ? (
          <section className="staff-surface" aria-labelledby="activity-title">
            <div className="staff-panel-head">
              <h2 id="activity-title">Recent activity</h2>
              {activity && activity.total > LATEST ? (
                <Link
                  href={`/admin/administration/activity?person=${member.id}`}
                  className="staff-link"
                >
                  See all
                </Link>
              ) : null}
            </div>
            {!activity ? (
              <Unavailable what="the activity" retryHref={retry} />
            ) : activity.items.length ? (
              <ol className="staff-history" aria-label="Recent activity">
                {activity.items.map((event) => (
                  <li key={event.id}>
                    <span className="font-medium">{adminActivity(event.action)}</span>
                    <time dateTime={event.created_at}>{formatWhen(event.created_at)}</time>
                  </li>
                ))}
              </ol>
            ) : (
              <Empty>No activity yet.</Empty>
            )}
          </section>
        ) : null}
      </div>
    </>
  );
}
