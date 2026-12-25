import Link from "next/link";
import type { ReactNode } from "react";
import { SessionLogoutButton } from "@/components/driver/logout-button";
import { BrandWordmark } from "@/components/shell/brand-wordmark";
import { requireRole } from "@/lib/auth/current-user";
import { CONTACT } from "@/lib/marketing/site";

const LINK = "text-muted hover:text-ink inline-flex min-h-11 items-center text-sm font-medium";

export default async function FleetLayout({ children }: { children: ReactNode }) {
  await requireRole("fleet_owner");
  return (
    <div className="advertiser-portal flex min-h-dvh flex-1 flex-col">
      <header className="border-edge border-b px-5">
        <div className="mx-auto flex w-full max-w-3xl flex-wrap items-center gap-x-6 py-3">
          <Link href="/fleet" className="mr-auto inline-flex min-h-11 items-center">
            <BrandWordmark />
          </Link>
          <nav aria-label="Fleet" className="flex gap-6">
            <Link href="/fleet" className={LINK}>
              Drivers
            </Link>
            <Link href="/fleet/bank-account" className={LINK}>
              Bank account
            </Link>
          </nav>
        </div>
      </header>
      <main className="mx-auto w-full max-w-3xl flex-1 px-5 py-8">{children}</main>
      <footer className="border-edge border-t px-5">
        <div className="mx-auto flex w-full max-w-3xl flex-wrap items-center gap-x-6 py-3">
          <a href={`mailto:${CONTACT.email}`} className={LINK}>
            Help: {CONTACT.email}
          </a>
          <Link href="/change-password" className={LINK}>
            Change password
          </Link>
          <SessionLogoutButton label="Sign out" className={LINK} />
        </div>
      </footer>
    </div>
  );
}
