import Link from "next/link";
import { PortalIcon } from "@/components/brand/portal-icon";
import { ActionDialog } from "@/components/staff/action-dialog";
import { DataTable, TableToolbar } from "@/components/staff/data-table";
import { Empty, Unavailable } from "@/components/staff/states";
import { Pagination } from "@/components/ui/pagination";
import { adminValueFailure } from "@/lib/api/admin-read";
import { createApiClient } from "@/lib/api/client";
import type { components } from "@/lib/api/schema";
import { getSessionToken } from "@/lib/auth/session";
import { formatMoney } from "@/lib/format";
import { loginWords } from "@/lib/staff/companies";
import { offsetOf, searchOf } from "@/lib/staff/query";
import { inviteDialog } from "./invite";
import { companiesHref, type CompaniesQuery } from "./query";

type Company = components["schemas"]["AdminOrganizationListItemRead"];

const PAGE = 25;

const companyLink = (row: Company) => (
  <Link href={`/admin/companies/${row.id}`} className="staff-row-link" data-row-link="">
    {row.name}
    <PortalIcon name="right" className="size-4 shrink-0 sm:hidden" />
  </Link>
);

/** Every company, with its login and what it owes; those needing an invite come first. */
export async function CompanyList({
  query,
  canManage,
}: {
  query: CompaniesQuery;
  canManage: boolean;
}) {
  const q = searchOf(query.q);
  const offset = offsetOf(query.offset);
  const api = createApiClient(await getSessionToken());
  const read = (login: "needs_invite" | undefined, from: number) =>
    api
      .GET("/api/v1/admin/advertiser-organizations", {
        params: { query: { q: login ? undefined : q, login, limit: PAGE, offset: from } },
      })
      .then(({ data }) => data)
      .catch(adminValueFailure);
  // The invite block shows only on the first, unsearched page.
  const first = !q && !offset;
  const [page, waiting] = await Promise.all([
    read(undefined, offset),
    first ? read("needs_invite", 0) : undefined,
  ]);
  return (
    <>
      {waiting?.items.length ? (
        <NeedsInvite companies={waiting.items} total={waiting.total} canManage={canManage} />
      ) : null}
      <div className="staff-one-line">
        <TableToolbar
          label="Find companies"
          q={q ?? ""}
          searchLabel="Search"
          clearHref={q ? companiesHref({}) : undefined}
        />
      </div>
      <section className="staff-surface" aria-label="Companies">
        {!page ? (
          <Unavailable retryHref={companiesHref({ q, offset: String(offset) })} />
        ) : (
          <DataTable<Company>
            caption="Companies"
            rows={page.items}
            rowKey={(row) => row.id}
            stack="rows"
            empty={<Empty>{q ? `No match for "${q}".` : "No companies."}</Empty>}
            columns={[
              { key: "company", header: "Company", cell: companyLink },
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
                cell: (row) => (
                  <span className="staff-num">
                    {row.live_campaign_count}
                    <span className="sm:hidden">
                      {row.live_campaign_count === 1 ? " active campaign" : " active campaigns"}
                    </span>
                  </span>
                ),
              },
              {
                key: "owing",
                header: "Owing",
                align: "end",
                // Always the amount, ₦0.00 when nothing is owed, as on the company page.
                cell: (row) => {
                  const owed = row.outstanding.filter((item) => Number(item.amount) > 0);
                  return (
                    <span className="staff-num staff-owing">
                      {owed.length
                        ? owed.map((item) => formatMoney(item.amount, item.currency)).join(" · ")
                        : formatMoney("0", "NGN")}
                      <span className="sm:hidden"> owing</span>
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
          hrefFor={(value) => companiesHref({ q, offset: String(value) })}
        />
      ) : null}
    </>
  );
}

/** Active companies with no login and no invite they can still use. */
function NeedsInvite({
  companies,
  total,
  canManage,
}: {
  companies: Company[];
  total: number;
  canManage: boolean;
}) {
  const more = total - companies.length;
  return (
    <section className="staff-invites" aria-labelledby="needs-invite">
      <div className="staff-section-head">
        <h2 id="needs-invite">Needs an invite</h2>
      </div>
      <div className="staff-surface">
        <DataTable<Company>
          caption="Companies that need an invite"
          rows={companies}
          rowKey={(row) => row.id}
          stack="rows"
          empty={null}
          columns={[
            { key: "company", header: "Company", cell: companyLink },
            {
              key: "login",
              header: "Login",
              cell: (row) =>
                row.login.status === "none" ? "No invite sent yet" : loginWords(row.login),
            },
            ...(canManage
              ? [
                  {
                    key: "actions",
                    header: "Actions",
                    align: "end" as const,
                    cell: (row: Company) => (
                      <ActionDialog
                        {...inviteDialog(
                          row.id,
                          row.login,
                          row.login.email ??
                            row.operational_contact_email ??
                            row.billing_email ??
                            "",
                        )}
                      />
                    ),
                  },
                ]
              : []),
          ]}
        />
      </div>
      {more > 0 ? (
        <p className="staff-sub mt-2">
          {more === 1 ? "1 more company needs" : `${more} more companies need`} an invite. Search
          the list below to find them.
        </p>
      ) : null}
    </section>
  );
}
