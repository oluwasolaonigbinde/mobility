import "server-only";
import { requireStaff } from "@/lib/staff/access";

/**
 * Each Administration page checks its own capability too: the layout's refusal does
 * not stop a page from rendering, and no read runs for someone who lacks it.
 */
export async function administrationAccess(capability: string) {
  const access = await requireStaff();
  return access.can(capability) ? access : undefined;
}
