import "server-only";
import type { ReactElement } from "react";
import { requireStaff, type StaffAccess } from "@/lib/staff/access";
import { workspaceById, type WorkspaceId } from "@/lib/staff/workspaces";
import { BelongsTo } from "./states";

/**
 * A workspace's own pages open for logins holding that workspace (Super Admin holds every
 * one), or a named capability that also needs the page. Anyone else sees whose page it is.
 */
export async function workspaceAccess(
  id: WorkspaceId,
  also?: string,
): Promise<{ access: StaffAccess; refusal?: ReactElement }> {
  const access = await requireStaff();
  const allowed =
    access.workspaces.some((workspace) => workspace.id === id) || Boolean(also && access.can(also));
  if (allowed) return { access };
  const home = access.workspaces[0];
  return {
    access,
    refusal: (
      <BelongsTo
        departments={[workspaceById(id).owner]}
        home={home ? { href: home.home, label: home.label } : undefined}
      />
    ),
  };
}
