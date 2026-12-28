import type { ReactNode } from "react";
import { BelongsTo } from "@/components/staff/states";
import { requireStaff } from "@/lib/staff/access";

/** Only Super Admin gets in. The three tabs share a title; the pages under a tab have their own. */
export default async function AdministrationLayout({ children }: { children: ReactNode }) {
  const access = await requireStaff();
  if (access.can("staff.manage")) return children;
  const home = access.workspaces[0];
  return (
    <BelongsTo
      departments={["super_admin"]}
      home={home ? { href: home.home, label: home.label } : undefined}
    />
  );
}
