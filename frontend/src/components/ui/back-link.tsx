import Link from "next/link";
import type { ReactNode } from "react";
import { PortalIcon } from "@/components/brand/portal-icon";

/** The way back to the list a page came from. */
export function BackLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <Link
      href={href}
      className="text-muted hover:text-amber mb-2 inline-flex min-h-11 items-center gap-1 text-sm font-medium"
    >
      <PortalIcon name="left" className="size-4" />
      {children}
    </Link>
  );
}
