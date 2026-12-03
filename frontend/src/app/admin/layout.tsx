import type { ReactNode } from "react";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { StaffShell } from "@/components/staff/staff-shell";
import { WORKSPACE_COOKIE, type SourceCounts } from "@/components/staff/staff-rail";
import { NoWorkspace } from "@/components/staff/states";
import { createApiClient } from "@/lib/api/client";
import { ApiError } from "@/lib/api/errors";
import { readAdminBadgeSummary } from "@/lib/api/navigation";
import { getSessionToken } from "@/lib/auth/session";
import { requireStaff } from "@/lib/staff/access";
import type { WorkspaceId } from "@/lib/staff/workspaces";

export default async function AdminLayout({ children }: { children: ReactNode }) {
  const access = await requireStaff();
  // One promise for this render; never a cross-user or cross-request cache.
  const counts: Promise<SourceCounts> = access.departments.length
    ? getSessionToken()
        .then((token) => readAdminBadgeSummary(createApiClient(token)))
        .then(({ data }) => data?.source_counts)
        .catch((error: unknown) => {
          if (error instanceof ApiError && error.status === 401) redirect("/login");
          return undefined;
        })
    : Promise.resolve(undefined);
  return (
    <StaffShell
      access={access}
      counts={counts}
      remembered={(await cookies()).get(WORKSPACE_COOKIE)?.value as WorkspaceId | undefined}
    >
      <div className="staff-page">{access.departments.length ? children : <NoWorkspace />}</div>
    </StaffShell>
  );
}
