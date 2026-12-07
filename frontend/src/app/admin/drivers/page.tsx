import type { Metadata } from "next";
import Link from "next/link";
import { ActionDialog } from "@/components/staff/action-dialog";
import { DataTable, TableToolbar, type Column } from "@/components/staff/data-table";
import { Empty, Unavailable } from "@/components/staff/states";
import { Pagination } from "@/components/ui/pagination";
import { ViewTabs } from "@/components/ui/tabs";
import { adminValueFailure } from "@/lib/api/admin-read";
import { createApiClient } from "@/lib/api/client";
import type { components } from "@/lib/api/schema";
import { getSessionToken } from "@/lib/auth/session";
import { requireStaff } from "@/lib/staff/access";
import { shortDay } from "@/lib/staff/format";
import { NONE } from "@/lib/staff/none";
import { resendSetupLinkAction } from "./actions";

export const metadata: Metadata = { title: "Drivers" };

type Driver = components["schemas"]["AdminDriverProfileRead"];
const PAGE = 25;
const TABS = [
  { id: "applied", label: "Applied", query: { stage: "applied" } },
  { id: "approved", label: "Approved", query: { stage: "approved" } },
  { id: "available", label: "Available", query: { stage: "available" } },
  { id: "on_a_job", label: "On a job", query: { stage: "on_a_job" } },
  { id: "suspended", label: "Suspended", query: { onboarding_status: "suspended" } },
  { id: "not_approved", label: "Not approved", query: { onboarding_status: "rejected" } },
] as const;

/** No setup link has been issued yet (approval's own send was skipped or failed). */
const neverSent = (driver: Driver) => (driver.account_setup?.state ?? "none") === "none";

function login(driver: Driver) {
  const setup = driver.account_setup;
  if (driver.login_status === "active") return "Active";
  if (setup?.state === "sent") return `Link sent ${shortDay(setup.sent_at) ?? ""}`.trim();
  if (setup?.state === "expired") return "Link expired";
  return "Not set up";
}

export default async function DriversPage({
  searchParams,
}: {
  searchParams: Promise<{ tab?: string; q?: string; offset?: string }>;
}) {
  const access = await requireStaff();
  const params = await searchParams;
  const tab = TABS.find((item) => item.id === params.tab) ?? TABS[0];
  const offset = Math.max(0, Math.floor(Number(params.offset) || 0));
  const q = params.q?.trim().slice(0, 120) || undefined;
  const api = createApiClient(await getSessionToken());
  const page = await api
    .GET("/api/v1/admin/drivers", {
      params: { query: { ...tab.query, q, limit: PAGE, offset } },
    })
    .then(({ data }) => data)
    .catch(adminValueFailure);
  const href = (next: { tab?: string; offset?: number }) => {
    const query = new URLSearchParams();
    const id = next.tab ?? tab.id;
    if (id !== "applied") query.set("tab", id);
    if (q && !next.tab) query.set("q", q);
    if (next.offset) query.set("offset", String(next.offset));
    return query.size ? `/admin/drivers?${query}` : "/admin/drivers";
  };
  const canResend = access.can("drivers.manage");

  const driver: Column<Driver> = {
    key: "driver",
    header: "Driver",
    cell: (row) => (
      <Link href={`/admin/drivers/${row.id}`} className="staff-row-link font-medium">
        {row.full_name}
      </Link>
    ),
  };
  const phone: Column<Driver> = { key: "phone", header: "Phone", cell: (row) => row.phone ?? NONE };
  const city: Column<Driver> = {
    key: "city",
    header: "City",
    cell: (row) => row.service_city ?? NONE,
  };
  // On a phone row the date keeps a word, "Since Sat 30 May": not the tab's own name again.
  const since = (
    header: string,
    at: (row: Driver) => string | null | undefined,
    word = "Since",
  ) => ({
    key: "since",
    header,
    cell: (row: Driver) => {
      const day = shortDay(at(row));
      return day ? (
        <span className="staff-num">
          <span className="sm:hidden">{word} </span>
          {day}
        </span>
      ) : (
        NONE
      );
    },
  });
  const columns: Column<Driver>[] =
    tab.id === "applied"
      ? [driver, phone, city, since("Applied", (row) => row.created_at)]
      : tab.id === "approved"
        ? [
            driver,
            phone,
            { key: "login", header: "Login", cell: login },
            ...(canResend
              ? [
                  {
                    key: "actions",
                    header: "Actions",
                    align: "end" as const,
                    cell: (row: Driver) =>
                      row.application_id &&
                      row.login_status === "invited" &&
                      row.account_setup?.state !== "used" ? (
                        <ActionDialog
                          label={neverSent(row) ? "Send link" : "Resend link"}
                          variant="link"
                          title={`Send ${neverSent(row) ? "a" : "a new"} setup link to ${row.full_name}?`}
                          description={row.email}
                          confirmLabel="Send link"
                          action={resendSetupLinkAction}
                          hidden={{
                            application_id: row.application_id,
                            client_request_id: crypto.randomUUID(),
                            name: row.full_name,
                          }}
                        />
                      ) : null,
                  },
                ]
              : []),
          ]
        : tab.id === "on_a_job"
          ? [
              driver,
              {
                key: "campaign",
                header: "Campaign",
                cell: ({ current_job: job }) =>
                  job ? (
                    <Link
                      href={`/admin/campaigns/${job.campaign_id}?tab=cars`}
                      className="staff-link"
                    >
                      {job.campaign_name}
                    </Link>
                  ) : (
                    NONE
                  ),
              },
              { key: "car", header: "Car", cell: (row) => row.current_job?.plate ?? NONE },
              {
                key: "since",
                header: "Since",
                cell: ({ current_job: job }) =>
                  job && !job.started_at ? (
                    "Not started"
                  ) : job?.started_at ? (
                    <span className="staff-num">
                      <span className="sm:hidden">Since </span>
                      {shortDay(job.started_at)}
                    </span>
                  ) : (
                    NONE
                  ),
              },
            ]
          : tab.id === "available"
            ? [driver, phone, city]
            : // The profile's last change, not the day of the suspension or refusal.
              [driver, phone, since("Last change", (row) => row.updated_at, "Last change")];

  return (
    <>
      <header className="staff-head">
        <h1>Drivers</h1>
        {canResend ? (
          <Link href="/admin/drivers/new" className="staff-btn staff-btn-primary">
            Add driver
          </Link>
        ) : null}
      </header>
      <ViewTabs
        fit
        label="Driver stage"
        items={TABS.map((item) => ({
          href: href({ tab: item.id }),
          label: item.label,
          active: item.id === tab.id,
        }))}
      />
      <TableToolbar
        label="Search drivers"
        q={q ?? ""}
        searchLabel="Name, phone or email"
        hidden={tab.id === "applied" ? {} : { tab: tab.id }}
        clearHref={q ? href({ tab: tab.id }) : undefined}
      />
      <section className="staff-surface" aria-label={tab.label}>
        {!page ? (
          <Unavailable retryHref={href({ offset })} />
        ) : (
          <>
            <DataTable
              caption={`${tab.label} drivers`}
              columns={columns}
              rows={page.items}
              rowKey={(row) => row.id}
              stack="rows"
              empty={<Empty>{q ? "No drivers match." : "No drivers here."}</Empty>}
            />
            <div className="px-4 pb-4 sm:px-6">
              <Pagination
                total={page.total}
                limit={PAGE}
                offset={offset}
                hrefFor={(next) => href({ offset: next })}
              />
            </div>
          </>
        )}
      </section>
    </>
  );
}
