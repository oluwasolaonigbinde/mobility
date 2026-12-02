"use client";

import { usePathname } from "next/navigation";
import { ViewTabs } from "@/components/ui/tabs";

const TABS = [
  { href: "/admin/administration", label: "Staff" },
  { href: "/admin/administration/activity", label: "Activity" },
  { href: "/admin/administration/system", label: "System" },
];

export function AdministrationTabs() {
  const pathname = usePathname() ?? "";
  const current = TABS.slice(1).find((tab) => pathname.startsWith(tab.href))?.href ?? TABS[0]!.href;
  return (
    <ViewTabs
      label="Administration"
      fit
      items={TABS.map((tab) => ({ ...tab, active: tab.href === current }))}
    />
  );
}
