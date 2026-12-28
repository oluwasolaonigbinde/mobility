import { requireRole } from "@/lib/auth/current-user";
import { createApiClient } from "@/lib/api/client";
import { getSessionToken } from "@/lib/auth/session";
import { loadAdvertiserPageData } from "@/lib/advertiser/page-data";
import { CompanyProfileForm } from "@/components/company/company-profile-form";
import { buttonClass } from "@/components/ui/button";
import { DataUnavailable } from "@/components/ui/data-unavailable";
import { SessionLogoutButton } from "@/components/driver/logout-button";
import { PageHeader } from "@/components/ui/page-header";
import { Panel } from "@/components/ui/panel";
import { updateCompanyAction } from "./actions";
import { ChangePassword } from "./change-password";

export const metadata = { title: "Account" };

export default async function AccountPage() {
  const me = await requireRole("advertiser");
  const api = createApiClient(await getSessionToken());
  const company = await loadAdvertiserPageData(() => api.GET("/api/v1/advertiser/company"));
  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader title="Your account" />
      <div className="grid grid-cols-1 gap-6">
        <Panel className="min-w-0 scroll-mt-24 p-6" id="company">
          <h2 className="font-display text-xl font-semibold">Company details</h2>
          {company.available ? (
            <>
              <p className="text-muted mt-1 mb-6 text-sm">
                Campaign emails go to your sign-in email, not these addresses.
              </p>
              <CompanyProfileForm company={company.data} action={updateCompanyAction} />
            </>
          ) : (
            <DataUnavailable
              what="Your company details"
              reason={company.reason}
              retryHref="/advertiser/account"
              className="mt-4"
              plain
            />
          )}
        </Panel>
        <Panel className="min-w-0 p-6">
          <h2 className="font-display text-xl font-semibold">Your sign-in</h2>
          <p className="mt-4 font-medium">{me.user.full_name}</p>
          <p className="text-muted mt-1 mb-5 text-sm break-words">{me.user.email}</p>
          <ChangePassword />
        </Panel>
        <SessionLogoutButton label="Sign out" className={buttonClass("ghost")} />
      </div>
    </div>
  );
}
