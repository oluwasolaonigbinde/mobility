import "server-only";
import { requireRole, type MeResponse } from "@/lib/auth/current-user";
import { isDepartment, workspacesFor, type Department, type Workspace } from "./workspaces";

/** The staff fields `/me` adds for staff logins (null for drivers and advertisers). */
export interface StaffContext {
  departments: Department[];
  capabilities: string[];
}

export interface StaffAccess {
  me: MeResponse;
  departments: Department[];
  workspaces: Workspace[];
  can: (capability: string) => boolean;
}

/** Read `me.staff` defensively: unknown department names are dropped, never trusted. */
export function staffContext(me: MeResponse): StaffContext {
  const staff = me.staff as Partial<StaffContext> | null | undefined;
  return {
    departments: Array.isArray(staff?.departments) ? staff.departments.filter(isDepartment) : [],
    capabilities: Array.isArray(staff?.capabilities)
      ? staff.capabilities.filter((value): value is string => typeof value === "string")
      : [],
  };
}

export function accessFor(me: MeResponse): StaffAccess {
  const { departments, capabilities } = staffContext(me);
  return {
    me,
    departments,
    workspaces: workspacesFor(departments),
    can: (capability) => capabilities.includes(capability),
  };
}

/** Page guard for staff pages. Showing or hiding is presentation; the API decides. */
export async function requireStaff(): Promise<StaffAccess> {
  return accessFor(await requireRole("admin"));
}
