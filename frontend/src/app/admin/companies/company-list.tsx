import Link from "next/link";
import { ActionDialog } from "@/components/staff/action-dialog";
import { ListFoot } from "@/components/staff/list-foot";
import { Chip } from "@/components/staff/chips";
import { EmailText } from "@/components/staff/contact-links";
import { DataTable, TableToolbar } from "@/components/staff/data-table";
import { Empty, Unavailable } from "@/components/staff/states";
import { adminValueFailure } from "@/lib/api/admin-read";
import { createApiClient } from "@/lib/api/client";
import type { components } from "@/lib/api/schema";
import { getSessionToken } from "@/lib/auth/session";
import { formatMoney } from "@/lib/format";
import { COMPANY_STATUS, companyStatus, inviteEnds } from "@/lib/staff/companies";
import { NONE } from "@/lib/staff/none";
import { noMatch, offsetOf, oneOf, searchOf } from "@/lib/staff/query";
import { inviteDialog } from "./invite";
import { companiesHref, LOGIN_FILTERS, SORTS, type CompaniesQuery } from "./query";

type Company = components["schemas"]["AdminOrganizationListItemRead"];

const PAGE = 25;

const companyLink = (row: Company) => (
  <Link href={`/admin/companies/${row.id}`} className="staff-row-link">
    {row.name}
  </Link>
);

/**
 * Every company in one table: its campaign contact, its status word, its running campaigns,
 * what it owes, and the invite it waits for. The menu's "needs an invite" number opens this
 * list filtered to exactly those companies.
 */
export async function CompanyList({
  query,
  canManage,
}: {
  query: CompaniesQuery;
  canManage: boolean;
}) {
  const q = searchOf(query.q);
  const login = oneOf(LOGIN_FILTERS, query.login);
  const sort = oneOf(
    SORTS.map((item) => item.value),
    query.sort,
  );
  const offset = offsetOf(query.offset);
  const values = { q, login, sort };
  const page = await createApiClient(await getSessionToken())
    .GET("/api/v1/admin/advertiser-organizations", {
      params: { query: { q, login, sort, limit: PAGE, offset } },
    })
    .then(({ data }) => data)
    .catch(adminValueFailure);
  return (
    <>
      <TableToolbar
        label="Find companies"
        q={q ?? ""}
        searchLabel="Search"
        placeholder="Company or contact"
        autoApply
        filters={[
          {
            name: "login",
            label: "Status",
            value: login ?? "",
            options: [
              { value: "", label: "All" },
              { value: "needs_invite", label: "Needs an invite" },
              ...LOGIN_FILTERS.filter((value) => value !== "needs_invite").map((value) => ({
                value,
                label: COMPANY_STATUS[value].label,
              })),
            ],
          },
          {
            name: "sort",
            label: "Sort",
            value: sort ?? "",
            phone: "more",
            options: SORTS.map((item, index) => ({
              value: index === 0 ? "" : item.value,
              label: item.label,
            })),
          },
        ]}
        clearHref={q || login || sort ? companiesHref({}) : undefined}
      />
      <section className="staff-surface" aria-label="Companies">
        {!page ? (
          <Unavailable
            what="companies"
            retryHref={companiesHref({ ...values, offset: String(offset) })}
          />
        ) : (
          <DataTable<Company>
            caption="Companies"
            rows={page.items}
            rowKey={(row) => row.id}
            stack="rows"
            empty={
              <Empty>
                {q
                  ? noMatch(q)
                  : login === "needs_invite"
                    ? "No company needs an invite."
                    : login
                      ? "No companies with this status."
                      : "No companies."}
              </Empty>
            }
            columns={[
              { key: "company", header: "Company", cell: companyLink },
              {
                key: "contact",
                header: "Campaign contact",
                cell: (row) =>
                  row.operational_contact_name || row.operational_contact_email ? (
                    <span className="grid">
                      <span>
                        {row.operational_contact_name ?? (
                          <EmailText address={row.operational_contact_email!} />
                        )}
                      </span>
                      {row.operational_contact_name && row.operational_contact_email ? (
                        <span className="staff-sub">
                          <EmailText address={row.operational_contact_email} />
                        </span>
                      ) : null}
                    </span>
                  ) : (
                    NONE
                  ),
              },
              {
                key: "login",
                header: "Status",
                phone: "amount",
                cell: (row) => {
                  const status = companyStatus(row.login);
                  const ends = inviteEnds(row.login);
                  return (
                    <span
                      className={`grid justify-items-start gap-1 max-sm:justify-items-end ${status.tone === "quiet" ? "max-sm:hidden" : ""}`}
                    >
                      <Chip tone={status.tone}>{status.label}</Chip>
                      {ends ? <span className="staff-sub font-normal">{ends}</span> : null}
                    </span>
                  );
                },
              },
              {
                key: "live",
                header: "Active campaigns",
                align: "end",
                cell: (row) => (
                  // A phone row says only what there is; the table keeps its zeros.
                  <span className={`staff-num ${row.live_campaign_count ? "" : "max-sm:hidden"}`}>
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
                // Always the amount, ₦0.00 when nothing is owed, as on the company page (left
                // out on a phone). One amount a line when it owes in more than one currency.
                cell: (row) => {
                  const owed = row.outstanding.filter((item) => Number(item.amount) > 0);
                  return owed.length ? (
                    <span className="staff-num">
                      {owed.map((item) => (
                        <span key={item.currency} className="block">
                          {formatMoney(item.amount, item.currency)}
                          <span className="sm:hidden"> owing</span>
                        </span>
                      ))}
                    </span>
                  ) : (
                    <span className="staff-num max-sm:hidden">{formatMoney("0", "NGN")}</span>
                  );
                },
              },
              ...(canManage
                ? [
                    {
                      key: "actions",
                      header: "Action",
                      align: "end" as const,
                      // Send invite while none was sent, Send invite again once it ran out;
                      // nothing while an invite can still be used.
                      cell: (row: Company) =>
                        ["none", "expired"].includes(row.login.company_status) ? (
                          <ActionDialog
                            {...inviteDialog(
                              row.id,
                              row.login,
                              row.login.email ??
                                row.operational_contact_email ??
                                row.billing_email ??
                                "",
                            )}
                            className="staff-btn staff-btn-secondary staff-btn-small"
                          />
                        ) : null,
                    },
                  ]
                : []),
            ]}
          />
        )}
        {page ? (
          <ListFoot
            total={page.total}
            limit={PAGE}
            offset={offset}
            hrefFor={(value) => companiesHref({ ...values, offset: String(value) })}
          />
        ) : null}
      </section>
    </>
  );
}
