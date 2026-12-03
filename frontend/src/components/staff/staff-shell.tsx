import type { ReactNode } from "react";
import { GlobalSearch } from "@/app/admin/global-search";
import { PortalIcon } from "@/components/brand/portal-icon";
import { NotificationCenter } from "@/components/notifications/notification-center";
import type { StaffAccess } from "@/lib/staff/access";
import type { WorkspaceId } from "@/lib/staff/workspaces";
import { StaffFrame, type SourceCounts } from "./staff-rail";
import { ToastProvider } from "./toast";

const isoDay = new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Lagos" });
const todayFormat = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Africa/Lagos",
  weekday: "short",
  day: "numeric",
  month: "short",
});

/** The staff portal shell: rail, top bar (search, notices, Nigeria date) and content. */
export function StaffShell({
  access,
  counts,
  remembered,
  now = new Date(),
  children,
}: {
  access: StaffAccess;
  counts: Promise<SourceCounts>;
  /** The workspace the person was last in, read from its cookie. */
  remembered?: WorkspaceId;
  now?: Date;
  children: ReactNode;
}) {
  return (
    <div className="admin-portal flex min-h-dvh flex-1 flex-col">
      <ToastProvider>
        <StaffFrame
          rail={{
            name: access.me.user.full_name,
            departments: access.departments,
            workspaceIds: access.workspaces.map((workspace) => workspace.id),
            counts,
            remembered: access.workspaces.some((workspace) => workspace.id === remembered)
              ? remembered
              : undefined,
          }}
          search={<GlobalSearch />}
          notices={
            <NotificationCenter
              compact
              canManageAdvertiserPreferences={false}
              sessionScope={access.me.user.id}
            />
          }
          today={
            <p className="staff-today">
              <PortalIcon name="clock" />
              <time dateTime={isoDay.format(now)}>{todayFormat.format(now)}</time>
              <span aria-hidden="true">·</span> Nigeria time
            </p>
          }
        >
          {children}
        </StaffFrame>
      </ToastProvider>
    </div>
  );
}
