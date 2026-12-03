import "server-only";
import { workspaceAccess } from "@/components/staff/workspace-access";

/** Compliance's pages; `also` lets another capability open one (dispute replies). */
export function complianceAccess(also?: string) {
  return workspaceAccess("compliance", also);
}
