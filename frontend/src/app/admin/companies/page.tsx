import type { Metadata } from "next";
import { ActionDialog, DialogField } from "@/components/staff/action-dialog";
import { workspaceAccess } from "@/components/staff/workspace-access";
import { addCompanyAction } from "./actions";
import { CompanyList } from "./company-list";
import type { CompaniesQuery } from "./query";

export const metadata: Metadata = { title: "Companies" };

/** The companies that advertise: a directory, with those needing an invite first. */
export default async function CompaniesPage({
  searchParams,
}: {
  searchParams: Promise<CompaniesQuery>;
}) {
  const { access, refusal } = await workspaceAccess("customer_service");
  if (refusal) return refusal;
  const query = await searchParams;
  const canManage = access.can("advertisers.manage");
  return (
    <>
      <header className="staff-head">
        <h1>Companies</h1>
        {canManage ? (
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
      <CompanyList query={query} canManage={canManage} />
    </>
  );
}
