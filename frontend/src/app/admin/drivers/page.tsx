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
import { DRIVER_STAGE_TONES, DRIVER_STAGE_WORDS, workBlockNote } from "@/lib/staff/driver-stages";
import { NONE } from "@/lib/staff/none";
import { hrefWith, offsetOf, searchOf } from "@/lib/staff/query";
import { resendSetupLinkAction } from "./actions";
import { areaNames } from "@/lib/driver/usual-areas";
import { Fleets } from "./fleets";

export const metadata: Metadata = { title: "Drivers" };

type Driver = components["schemas"]["AdminDriverProfileRead"];
const PAGE = 25;
/** The Status choices and what each asks the API for; All asks for neither filter. */
const STATUSES = [
  { id: "applied", label: "Applied", query: { stage: "applied" } },
  { id: "approved", label: "Approved", query: { stage: "approved" } },
  { id: "available", label: "Available", query: { stage: "available" } },
  { id: "on_a_job", label: "On a job", query: { stage: "on_a_job" } },
  { id: "needs_renewal", label: "Needs renewal", query: { stage: "needs_renewal" } },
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

/** Where each applicant's application stands, from the review lists (D157: the same rules). */
type Waiting = { person: Set<string>; bank: Set<string>; car: Set<string>; complete: boolean };

/** An applicant: what their application waits for, or when they applied when that is unknown. */
function appliedNote(driver: Driver, waiting: Waiting | undefined) {
  if (waiting?.person.has(driver.id)) return "Ready for review";
  if (waiting?.bank.has(driver.id)) return "Waiting for Finance's bank check";
  if (waiting?.car.has(driver.id)) return "Car ready for review";
  if (waiting?.complete) return "Waiting for the driver's documents";
  const day = shortDay(driver.created_at);
  return day ? `Since ${day}` : null;
}

/** Why an approved driver can't take jobs ("other"): their login is off or their fleet isn't active. */
function otherNote(driver: Driver) {
  if (driver.login_status === "suspended" || driver.login_status === "disabled")
    return "Login turned off";
  return workBlockNote(driver.work_blocks);
}

/** What the status chip alone does not say. */
function statusNote(driver: Driver, waiting: Waiting | undefined) {
  if (shownStage(driver) !== driver.stage && driver.stage === "applied")
    return "Application still open";
  if (driver.stage === "applied") return appliedNote(driver, waiting);
  if (driver.stage === "approved") return login(driver);
  if (driver.stage === "needs_renewal") return workBlockNote(driver.work_blocks);
  if (driver.stage === "other") return otherNote(driver);
  return null;
}

/**
 * Which applicants on the page are waiting for a review, and which for a bank check or a car
 * review: three reads of the review lists, made only when the page shows an applicant. An
 * applicant in none of them waits on the driver, said only when every list was read whole.
 */
async function readWaiting(
  api: ReturnType<typeof createApiClient>,
  q: string | undefined,
): Promise<Waiting | undefined> {
  const LIMIT = 100;
  const drivers = (review: "person" | "bank_check") =>
    api
      .GET("/api/v1/admin/drivers", {
        params: { query: { stage: "applied", review, q, limit: LIMIT, offset: 0 } },
      })
      .then(({ data }) => data)
      .catch(adminValueFailure);
  const [person, bank, cars] = await Promise.all([
    drivers("person"),
    drivers("bank_check"),
    api
      .GET("/api/v1/admin/vehicles", {
        params: { query: { status: "pending", limit: LIMIT, offset: 0 } },
      })
      .then(({ data }) => data)
      .catch(adminValueFailure),
  ]);
  if (!person || !bank || !cars) return undefined;
  return {
    person: new Set(person.items.map((item) => item.id)),
    bank: new Set(bank.items.map((item) => item.id)),
    car: new Set(cars.items.map((item) => item.driver_profile_id)),
    complete: [person, bank, cars].every((list) => list.total <= list.items.length),
  };
}

export default async function DriversPage({
  searchParams,
}: {
  searchParams: Promise<{
    status?: string;
    q?: string;
    offset?: string;
    fleets_offset?: string;
  }>;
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
  const waiting = page?.items.some((row) => shownStage(row) === "applied")
    ? await readWaiting(api, q)
    : undefined;
  const fleetsOffset = offsetOf(params.fleets_offset);
  const fleets = await api
    .GET("/api/v1/admin/fleets", { params: { query: { limit: PAGE, offset: fleetsOffset } } })
    .then(({ data }) => data)
    .catch(adminValueFailure);
  // Moving one list's page leaves the other where it was.
  const href = (next: { offset?: number; fleets_offset?: number }) =>
    hrefWith("/admin/drivers", {
      status: status?.id,
      q,
      offset: next.offset ?? offset,
      fleets_offset: next.fleets_offset ?? fleetsOffset,
    });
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
    {
      key: "areas",
      header: "Usual areas",
      cell: (row) => areaNames(row.usual_areas) || NONE,
    },
    {
      key: "status",
      header: "Status",
      phone: "amount",
      cell: (row) => {
        const note = statusNote(row, waiting);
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
            // Only an approved driver is waiting for a setup link; one whose approvals lapsed
            // first still needs it, to sign in and renew (D221).
            cell: (row: Driver) =>
              ["approved", "needs_renewal", "other"].includes(row.stage) &&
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
        searchLabel="Name, phone, email or fleet"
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
      <Fleets
        page={fleets}
        limit={PAGE}
        offset={fleetsOffset}
        hrefFor={(next) => href({ fleets_offset: next })}
        canChange={access.can("drivers.status")}
      />
    </>
  );
}
