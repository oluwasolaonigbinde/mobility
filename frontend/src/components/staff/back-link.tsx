"use client";

import Link from "next/link";
import type { BackTarget } from "@/lib/staff/back-trail";
import { useBackOrigin } from "./back-trail-recorder";

/**
 * "‹ Advertiser payments": back to the page the person came from in this tab, with its tab,
 * filters, page and scroll. With no such page (opened by address, a new tab, no JavaScript)
 * it is the fixed `fallback`, a page the signed-in person may open.
 */
export function BackLink({ fallback }: { fallback?: BackTarget }) {
  const { origin, goBack } = useBackOrigin();
  if (origin && goBack) {
    return (
      <nav aria-label="Back" className="staff-crumbs">
        <Link
          href={origin.address}
          onClick={(event) => {
            // A new tab or window opens the address itself.
            if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
            event.preventDefault();
            goBack(origin);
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
