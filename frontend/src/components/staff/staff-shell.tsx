import type { ReactNode } from "react";
import { GlobalSearch } from "@/app/admin/global-search";
import { NotificationCenter } from "@/components/notifications/notification-center";
import type { StaffAccess } from "@/lib/staff/access";
import type { WorkspaceId } from "@/lib/staff/workspaces";
import { BackTrail } from "./back-trail-recorder";
import { StaffClock } from "./staff-clock";
import { StaffFrame, type SourceCounts } from "./staff-rail";
import { ToastProvider } from "./toast";

/** The staff portal shell: rail, top bar (search, notices, Nigeria date and time) and content. */
export function StaffShell({
  access,
  counts,
  remembered,
  trailKey,
  now = new Date(),
  children,
}: {
  access: StaffAccess;
  counts: Promise<SourceCounts>;
  /** The workspace the person was last in, read from its cookie. */
  remembered?: WorkspaceId;
  /** Where this tab keeps its Back trail: the staff member and this sign-in. */
  trailKey: string;
  now?: Date;
  children: ReactNode;
}) {
  return (
    <div className="admin-portal flex min-h-dvh flex-1 flex-col">
      <ToastProvider>
        <BackTrail storageKey={trailKey}>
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
            today={<StaffClock start={now.getTime()} />}
          >
            {children}
          </StaffFrame>
        </BackTrail>
      </ToastProvider>
    </div>
  );
}
