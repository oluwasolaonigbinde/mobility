import Link from "next/link";
import type { ReactNode } from "react";
import type { MeResponse } from "@/lib/auth/current-user";
import { SessionLogoutButton } from "@/components/driver/logout-button";
import { NotificationCenter } from "@/components/notifications/notification-center";
import { BrandWordmark } from "./brand-wordmark";
import { AdvertiserMenu, AdvertiserSidebar } from "./advertiser-navigation";
import { OpenRowsMain } from "@/components/ui/open-rows";

export function AdvertiserShell({ me, children }: { me: MeResponse; children: ReactNode }) {
  const org = me.advertiser_organization;
  const account = (
    <>
      <p className="truncate text-sm font-semibold">{me.user.full_name}</p>
      <p className="text-muted mt-1 truncate text-sm">{org?.name}</p>
      <SessionLogoutButton
        label="Sign out"
        className="text-muted hover:text-coral mt-3 min-h-11 text-sm font-medium"
      />
    </>
  );
  return (
    <div className="advertiser-portal flex min-h-dvh flex-1">
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-[100] focus:rounded focus:bg-white focus:p-3"
      >
        Skip to content
      </a>
      <AdvertiserSidebar account={account} />
      <div className="flex min-w-0 flex-1 flex-col">
        {/* On a phone it stays in view, so the menu and the notices are always in reach. */}
        <header className="portal-top sticky -top-3 z-40 flex shrink-0 items-start gap-3 px-5 pt-5 md:relative md:top-0 md:px-10 md:pt-6">
          <AdvertiserMenu account={account} />
          <Link href="/advertiser" className="flex min-h-11 items-center md:hidden">
            <BrandWordmark />
          </Link>
          <div className="ml-auto">
            <NotificationCenter
              compact
              sessionScope={me.user.id}
              canManageAdvertiserPreferences={org?.membership_role === "advertiser"}
            />
          </div>
        </header>
        <OpenRowsMain id="main" className="min-w-0 flex-1 px-5 pt-5 pb-12 md:px-10">
          {children}
        </OpenRowsMain>
      </div>
    </div>
  );
}
