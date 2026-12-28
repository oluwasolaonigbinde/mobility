import { PageNotFound } from "@/components/staff/states";
import { requireStaff } from "@/lib/staff/access";

/** A wrong or old staff link keeps the menu, and leads to the person's own first page. */
export default async function StaffNotFound() {
  const home = (await requireStaff()).workspaces[0];
  return <PageNotFound home={home && { href: home.home, label: home.label }} />;
}
