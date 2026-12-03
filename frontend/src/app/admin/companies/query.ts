import { hrefWith } from "@/lib/staff/query";

export const COMPANIES = "/admin/companies";

export type CompaniesQuery = {
  tab?: string;
  q?: string;
  /** Companies: a login state, or needs_invite (no login, or the link expired). */
  login?: string;
  /** Enquiries: new (default), added or closed. */
  status?: string;
  offset?: string;
};

export const LOGIN_FILTERS = [
  { value: "", label: "All" },
  { value: "active", label: "Active" },
  { value: "invited", label: "Invited" },
  { value: "needs_invite", label: "Invite expired" },
  { value: "suspended", label: "Suspended" },
] as const;

export function companiesHref(values: CompaniesQuery): string {
  return hrefWith(COMPANIES, {
    ...values,
    tab: values.tab === "companies" ? undefined : values.tab,
    status: values.status === "new" ? undefined : values.status,
    offset: values.offset === "0" ? undefined : values.offset,
  });
}
