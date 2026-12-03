import type { ReactNode } from "react";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { StaffShell } from "@/components/staff/staff-shell";
import { WORKSPACE_COOKIE, type SourceCounts } from "@/components/staff/staff-rail";
import { NoWorkspace } from "@/components/staff/states";
import { ApiError } from "@/lib/api/errors";
import { requireStaff } from "@/lib/staff/access";
import { readBadgeSummary } from "@/lib/staff/counts";
import type { WorkspaceId } from "@/lib/staff/workspaces";

export default async function AdminLayout({ children }: { children: ReactNode }) {
  const access = await requireStaff();
  // The same read the page's counts use, once per request; never a cross-user cache.
  const counts: Promise<SourceCounts> = access.departments.length
    ? readBadgeSummary()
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
