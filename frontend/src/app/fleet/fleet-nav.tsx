"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { cx } from "@/lib/cx";

const ITEMS = [
  { href: "/fleet", label: "Home" },
  { href: "/fleet/bank-account", label: "Bank account" },
];

export function FleetNav() {
  const path = usePathname();
  return (
    <nav aria-label="Fleet" className="flex gap-6">
      {ITEMS.map(({ href, label }) => (
        <Link
          key={href}
          href={href}
          aria-current={path === href ? "page" : undefined}
          className={cx(
            "hover:text-ink inline-flex min-h-11 items-center text-sm font-medium",
            path === href ? "text-ink" : "text-muted",
          )}
        >
          {label}
        </Link>
      ))}
    </nav>
  );
}
