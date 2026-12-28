import type { ReactNode } from "react";
import { readSourceCounts, sourceCount } from "@/lib/staff/counts";
import { AdministrationHead } from "./tabs";

export default async function AdministrationTabsLayout({ children }: { children: ReactNode }) {
  return (
    <>
      {/* The menu's Administration number counts these alerts, so it shows on their tab. */}
      <AdministrationHead system={sourceCount(await readSourceCounts(), "system_alerts")} />
      {children}
    </>
  );
}
