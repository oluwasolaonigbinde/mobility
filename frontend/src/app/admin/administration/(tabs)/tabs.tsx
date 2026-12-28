"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { ViewTabs } from "@/components/ui/tabs";

const STAFF = "/admin/administration";
const SYSTEM = `${STAFF}/system`;
const TABS = [
  { href: STAFF, label: "Staff" },
  { href: `${STAFF}/activity`, label: "Activity" },
  { href: SYSTEM, label: "System" },
];

/**
 * The title, with the Staff tab's own button beside it, and the tabs. `system`: the open system
 * alerts, the same count as the menu's Administration number.
 */
export function AdministrationHead({ system }: { system?: number }) {
  const pathname = usePathname() ?? "";
  const current = TABS.slice(1).find((tab) => pathname.startsWith(tab.href))?.href ?? STAFF;
  return (
    <>
      {/* As tall with the button as without, so the tabs stay where they are. */}
      <header className="staff-head min-h-10">
        <h1>Administration</h1>
        {current === STAFF ? (
          <Link href={`${STAFF}/staff/new`} className="staff-btn staff-btn-primary">
            Add staff
          </Link>
        ) : null}
      </header>
      <ViewTabs
        label="Administration"
        items={TABS.map((tab) => ({
          ...tab,
          active: tab.href === current,
          count: tab.href === SYSTEM ? system : undefined,
        }))}
      />
    </>
  );
}
