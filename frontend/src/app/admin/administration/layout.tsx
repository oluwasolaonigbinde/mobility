import type { ReactNode } from "react";
import { BelongsTo } from "@/components/staff/states";
import { requireStaff } from "@/lib/staff/access";
import { AdministrationTabs } from "./tabs";

export default async function AdministrationLayout({ children }: { children: ReactNode }) {
  const access = await requireStaff();
  if (!access.can("staff.manage")) {
    const home = access.workspaces[0];
    return (
      <BelongsTo
        departments={["super_admin"]}
        home={home ? { href: home.home, label: home.label } : undefined}
      />
    );
  }
  return (
    <>
      <header className="staff-head mb-4 lg:mb-6">
        <h1>Administration</h1>
      </header>
      <AdministrationTabs />
      {children}
    </>
  );
}
