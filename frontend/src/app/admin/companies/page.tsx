import type { Metadata } from "next";
import { ActionDialog, DialogField } from "@/components/staff/action-dialog";
import { workspaceAccess } from "@/components/staff/workspace-access";
import { ViewTabs } from "@/components/ui/tabs";
import { readSourceCounts, sourceCount } from "@/lib/staff/counts";
import { addCompanyAction } from "./actions";
import { CompanyList } from "./company-list";
import { Enquiries } from "./enquiries";
import { companiesHref, type CompaniesQuery } from "./query";

export const metadata: Metadata = { title: "Companies" };

/** The companies that advertise, and the website enquiries that may become one. */
export default async function CompaniesPage({
  searchParams,
}: {
  searchParams: Promise<CompaniesQuery>;
}) {
  const { access, refusal } = await workspaceAccess("customer_service");
  if (refusal) return refusal;
  const query = await searchParams;
  const tab = query.tab === "enquiries" ? "enquiries" : "companies";
  const counts = await readSourceCounts();
  const canManage = access.can("advertisers.manage");
  return (
    <>
      <header className="staff-head">
        <h1>Companies</h1>
        {/* On Enquiries each row has its own Add company. */}
        {canManage && tab === "companies" ? (
          <ActionDialog
            label="Add company"
            title="Add company"
            description="The login invite goes to this email."
            confirmLabel="Add company"
            action={addCompanyAction}
          >
            <DialogField label="Company name">
              <input name="name" required maxLength={255} autoComplete="organization" />
            </DialogField>
            <DialogField label="Login email">
              <input name="email" type="email" required maxLength={254} autoComplete="email" />
            </DialogField>
          </ActionDialog>
        ) : null}
      </header>
      <ViewTabs
        fit
        label="Companies"
        items={[
          { href: companiesHref({}), label: "Companies", active: tab === "companies" },
          {
            href: companiesHref({ tab: "enquiries" }),
            label: "Enquiries",
            active: tab === "enquiries",
            count: sourceCount(counts, "enquiries"),
          },
        ]}
      />
      {tab === "companies" ? (
        <CompanyList query={query} />
      ) : (
        <Enquiries query={query} canManage={canManage} />
      )}
    </>
  );
}
