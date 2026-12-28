import type { ReactNode } from "react";
import { PortalIcon } from "@/components/brand/portal-icon";
import { cx } from "@/lib/cx";

/** The line that says an action worked. */
export function Done({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <p role="status" className={cx("text-green flex items-center gap-1.5 text-sm", className)}>
      <PortalIcon name="check" className="size-4 shrink-0" />
      {children}
    </p>
  );
}
