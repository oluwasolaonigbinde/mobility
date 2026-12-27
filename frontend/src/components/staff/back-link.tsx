"use client";

import Link from "next/link";
import { staffAddress, type BackTarget } from "@/lib/staff/back-trail";
import { useBackOrigin } from "./back-trail-recorder";

/**
 * "‹ Advertiser payments": back to the page the person came from in this tab, with its tab,
 * filters, page and scroll. With no such page (opened by address, a new tab, no JavaScript)
 * it is the fixed `fallback`, a page the signed-in person may open. `fixed` always goes there:
 * an item shown in place of its list (the Inbox) is the same page to the trail.
 */
export function BackLink({ fallback, fixed = false }: { fallback?: BackTarget; fixed?: boolean }) {
  const { origin, goBack } = useBackOrigin();
  // Only ever a staff portal page; anything else stored is ignored for the fallback.
  const href = fixed ? undefined : origin && staffAddress(origin.address);
  if (origin && href && goBack) {
    return (
      <nav aria-label="Back" className="staff-crumbs">
        <Link
          href={href}
          onClick={(event) => {
            // A new tab or window opens the address itself.
            if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
            if (goBack(origin)) event.preventDefault();
          }}
        >
          {origin.title || fallback?.label || "Back"}
        </Link>
      </nav>
    );
  }
  if (!fallback) return null;
  return (
    <nav aria-label="Back" className="staff-crumbs">
      <Link href={fallback.href}>{fallback.label}</Link>
    </nav>
  );
}
