import Link from "next/link";
import { DataTable, TableToolbar } from "@/components/staff/data-table";
import { Empty, Unavailable } from "@/components/staff/states";
import { Pagination } from "@/components/ui/pagination";
import { adminValueFailure } from "@/lib/api/admin-read";
import { createApiClient } from "@/lib/api/client";
import type { components } from "@/lib/api/schema";
import { getSessionToken } from "@/lib/auth/session";
import { formatMoney } from "@/lib/format";
import { loginWords } from "@/lib/staff/companies";
import { offsetOf, oneOf, searchOf } from "@/lib/staff/query";
import { LOGIN_FILTERS, companiesHref, type CompaniesQuery } from "./query";

type Company = components["schemas"]["AdminOrganizationListItemRead"];

const PAGE = 25;
const LOGINS = ["active", "invited", "needs_invite", "suspended"] as const;

/** Every company, with its login and what it owes. */
export async function CompanyList({ query }: { query: CompaniesQuery }) {
  const q = searchOf(query.q);
  const login = oneOf(LOGINS, query.login);
  const offset = offsetOf(query.offset);
  const page = await createApiClient(await getSessionToken())
    .GET("/api/v1/admin/advertiser-organizations", {
      params: { query: { q, login, limit: PAGE, offset } },
    })
    .then(({ data }) => data)
    .catch(adminValueFailure);
  const base = { q, login };
  return (
    <>
      <TableToolbar
        label="Find companies"
        q={q ?? ""}
        searchLabel="Company"
        filters={[
          { name: "login", label: "Login", value: login ?? "", options: [...LOGIN_FILTERS] },
        ]}
        clearHref={q || login ? companiesHref({}) : undefined}
      />
      <section className="staff-surface" aria-label="Companies">
        {!page ? (
          <Unavailable retryHref={companiesHref({ ...base, offset: String(offset) })} />
        ) : (
          <DataTable<Company>
            caption="Companies"
            rows={page.items}
            rowKey={(row) => row.id}
            empty={<Empty>{q ? `No match for "${q}".` : "No companies."}</Empty>}
            columns={[
              {
                key: "company",
                header: "Company",
                cell: (row) => (
                  <Link href={`/admin/companies/${row.id}`} className="staff-row-link font-medium">
                    {row.name}
                  </Link>
                ),
              },
              {
                key: "login",
                header: "Login",
                cell: (row) =>
                  row.status === "active" ? loginWords(row.login) : "Company suspended",
              },
              {
                key: "live",
                header: "Active campaigns",
                align: "end",
                cell: (row) => <span className="staff-num">{row.live_campaign_count}</span>,
              },
              {
                key: "owing",
                header: "Owing",
                align: "end",
                // Always the amount, ₦0.00 when nothing is owed, as on the company page.
                cell: (row) => {
                  const owed = row.outstanding.filter((item) => Number(item.amount) > 0);
                  return (
                    <span className="staff-num">
                      {owed.length
                        ? owed.map((item) => formatMoney(item.amount, item.currency)).join(" · ")
                        : formatMoney("0", "NGN")}
                    </span>
                  );
                },
              },
            ]}
          />
        )}
      </section>
      {page ? (
        <Pagination
          total={page.total}
          limit={PAGE}
          offset={offset}
          hrefFor={(value) => companiesHref({ ...base, offset: String(value) })}
        />
      ) : null}
    </>
  );
}
