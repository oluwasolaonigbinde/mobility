import { hrefWith } from "@/lib/staff/query";

export const COMPANIES = "/admin/companies";

export type CompaniesQuery = {
  q?: string;
  offset?: string;
};

export function companiesHref(values: CompaniesQuery): string {
  return hrefWith(COMPANIES, {
    ...values,
    offset: values.offset === "0" ? undefined : values.offset,
  });
}
