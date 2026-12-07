import { hrefWith } from "@/lib/staff/query";

export const COMPANIES = "/admin/companies";

/** Every value comes from the address bar, so each is checked before use. */
export type CompaniesQuery = {
  q?: string;
  /** A company status word, or `needs_invite` (the menu's "needs an invite" count). */
  login?: string;
  sort?: string;
  offset?: string;
};

/** The status filter: the server's company status words, plus the invite count's own rows. */
export const LOGIN_FILTERS = [
  "needs_invite",
  "none",
  "invited",
  "expired",
  "active",
  "suspended",
  "disabled",
] as const;
export type LoginFilter = (typeof LOGIN_FILTERS)[number];

/** Sorts the server allows; name A to Z when none is chosen. */
export const SORTS = [
  { value: "name", label: "Name, A to Z" },
  { value: "newest", label: "Newest first" },
  { value: "active_campaigns", label: "Most active campaigns" },
] as const;
export type CompanySort = (typeof SORTS)[number]["value"];

export function companiesHref(values: CompaniesQuery): string {
  return hrefWith(COMPANIES, {
    ...values,
    offset: values.offset === "0" ? undefined : values.offset,
  });
}
