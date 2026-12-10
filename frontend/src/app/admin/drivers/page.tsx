import type { Metadata } from "next";
import Link from "next/link";
import { ActionDialog } from "@/components/staff/action-dialog";
import { Chip } from "@/components/staff/chips";
import { DataTable, TableToolbar, type Column } from "@/components/staff/data-table";
import { Empty, Unavailable } from "@/components/staff/states";
import { Pagination } from "@/components/ui/pagination";
import { adminValueFailure } from "@/lib/api/admin-read";
import { createApiClient } from "@/lib/api/client";
import type { components } from "@/lib/api/schema";
import { getSessionToken } from "@/lib/auth/session";
import { requireStaff } from "@/lib/staff/access";
import { shortDay } from "@/lib/staff/format";
import { DRIVER_STAGE_TONES, DRIVER_STAGE_WORDS } from "@/lib/staff/driver-stages";
import { NONE } from "@/lib/staff/none";
import { hrefWith, offsetOf, searchOf } from "@/lib/staff/query";
import { resendSetupLinkAction } from "./actions";

export const metadata: Metadata = { title: "Drivers" };

type Driver = components["schemas"]["AdminDriverProfileRead"];
const PAGE = 25;
/** The Status choices and what each asks the API for; All asks for neither filter. */
const STATUSES = [
  { id: "applied", label: "Applied", query: { stage: "applied" } },
  { id: "approved", label: "Approved", query: { stage: "approved" } },
  { id: "available", label: "Available", query: { stage: "available" } },
  { id: "on_a_job", label: "On a job", query: { stage: "on_a_job" } },
  { id: "suspended", label: "Suspended", query: { onboarding_status: "suspended" } },
  { id: "not_approved", label: "Not approved", query: { onboarding_status: "rejected" } },
] as const;

/** No setup link has been issued yet (approval's own send was skipped or failed). */
const neverSent = (driver: Driver) => (driver.account_setup?.state ?? "none") === "none";

/** An approved driver's login, while it is not yet set up. */
function login(driver: Driver) {
  const setup = driver.account_setup;
  if (driver.login_status === "active") return null;
  if (setup?.state === "sent") return `Link sent ${shortDay(setup.sent_at) ?? ""}`.trim();
  if (setup?.state === "expired") return "Link expired";
  return "Not set up";
}

/**
 * The stage the chip shows. A driver suspended or refused while their application is still
 * open keeps the server stage "Applied": the stronger state is the chip, the stage the note.
 */
function shownStage(driver: Driver): Driver["stage"] {
  if (driver.onboarding_status === "suspended") return "suspended";
  if (driver.onboarding_status === "rejected") return "not_approved";
  return driver.stage;
}

/** What the status chip alone does not say. */
function statusNote(driver: Driver) {
  if (shownStage(driver) !== driver.stage && driver.stage === "applied")
    return "Application still open";
  if (driver.stage === "applied") {
    const day = shortDay(driver.created_at);
    return day ? `Since ${day}` : null;
  }
  if (driver.stage === "approved") return login(driver);
  return null;
}

export default async function DriversPage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string; q?: string; offset?: string }>;
}) {
  const access = await requireStaff();
  const params = await searchParams;
  const status = STATUSES.find((item) => item.id === params.status);
  const offset = offsetOf(params.offset);
  const q = searchOf(params.q);
  const api = createApiClient(await getSessionToken());
  const page = await api
    .GET("/api/v1/admin/drivers", {
      params: { query: { ...status?.query, q, limit: PAGE, offset } },
    })
    .then(({ data }) => data)
    .catch(adminValueFailure);
  const href = (next: { offset?: number }) =>
    hrefWith("/admin/drivers", { status: status?.id, q, offset: next.offset });
  const canResend = access.can("drivers.manage");

  const columns: Column<Driver>[] = [
    {
      key: "driver",
      header: "Driver",
      cell: (row) => (
        <Link href={`/admin/drivers/${row.id}`} className="staff-row-link font-medium">
          {row.full_name}
        </Link>
      ),
    },
    { key: "phone", header: "Phone", cell: (row) => row.phone ?? NONE },
    { key: "city", header: "City", cell: (row) => row.service_city ?? NONE },
    {
      key: "status",
      header: "Status",
      phone: "amount",
      cell: (row) => {
        const note = statusNote(row);
        return (
          <span className="grid justify-items-start gap-1 max-sm:justify-items-end">
            <Chip tone={DRIVER_STAGE_TONES[shownStage(row)]}>
              {DRIVER_STAGE_WORDS[shownStage(row)]}
            </Chip>
            {note ? <span className="staff-sub">{note}</span> : null}
          </span>
        );
      },
    },
    {
      key: "campaign",
      header: "Campaign",
      cell: ({ current_job: job }) =>
        job ? (
          <span className="grid">
            <Link href={`/admin/campaigns/${job.campaign_id}?tab=cars`} className="staff-link">
              {job.campaign_name}
            </Link>
            <span className="staff-sub">
              {job.plate} · {job.started_at ? `Since ${shortDay(job.started_at)}` : "Not started"}
            </span>
          </span>
        ) : (
          NONE
        ),
    },
    ...(canResend
      ? [
          {
            key: "action",
            header: "Action",
            align: "end" as const,
            // Only an approved driver is waiting for a setup link.
            cell: (row: Driver) =>
              row.stage === "approved" &&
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
  ];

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
      <TableToolbar
        label="Find drivers"
        q={q ?? ""}
        searchLabel="Name, phone or email"
        autoApply
        filters={[
          {
            name: "status",
            label: "Status",
            value: status?.id ?? "",
            options: [
              { value: "", label: "All" },
              ...STATUSES.map((item) => ({ value: item.id, label: item.label })),
            ],
          },
        ]}
        clearHref={q || status ? "/admin/drivers" : undefined}
      />
      <section className="staff-surface" aria-label="Drivers">
        {!page ? (
          <Unavailable retryHref={href({ offset })} />
        ) : (
          <>
            <DataTable
              caption={status ? `${status.label} drivers` : "Drivers"}
              columns={columns}
              rows={page.items}
              rowKey={(row) => row.id}
              stack="rows"
              empty={<Empty>{q || status ? "No drivers match." : "No drivers yet."}</Empty>}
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
