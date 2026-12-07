"use client";

import { usePathname } from "next/navigation";
import { ViewTabs } from "@/components/ui/tabs";

const SYSTEM = "/admin/administration/system";
const TABS = [
  { href: "/admin/administration", label: "Staff" },
  { href: "/admin/administration/activity", label: "Activity" },
  { href: SYSTEM, label: "System" },
];

/** `system`: the open system alerts, the same count as the menu's Administration number. */
export function AdministrationTabs({ system }: { system?: number }) {
  const pathname = usePathname() ?? "";
  const current = TABS.slice(1).find((tab) => pathname.startsWith(tab.href))?.href ?? TABS[0]!.href;
  return (
    <ViewTabs
      label="Administration"
      fit
      items={TABS.map((tab) => ({
        ...tab,
        active: tab.href === current,
        count: tab.href === SYSTEM ? system : undefined,
      }))}
    />
  );
}
