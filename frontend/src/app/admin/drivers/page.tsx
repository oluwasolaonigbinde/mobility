import type { Metadata } from "next";
import Link from "next/link";
import { ActionDialog } from "@/components/staff/action-dialog";
import { Chip } from "@/components/staff/chips";
import { DataTable, TableToolbar, type Column } from "@/components/staff/data-table";
import { ListFoot } from "@/components/staff/list-foot";
import { Unavailable } from "@/components/staff/states";
import { ViewTabs } from "@/components/ui/tabs";
import { adminValueFailure } from "@/lib/api/admin-read";
import { createApiClient } from "@/lib/api/client";
import type { components } from "@/lib/api/schema";
import { getSessionToken } from "@/lib/auth/session";
import { requireStaff } from "@/lib/staff/access";
import { shortDay } from "@/lib/staff/format";
import {
  appliedNote,
  DRIVER_STAGE_TONES,
  DRIVER_STAGE_WORDS,
  shownStage,
  stageLines,
} from "@/lib/staff/driver-stages";
import { NONE } from "@/lib/staff/none";
import { hrefWith, noMatch, offsetOf, searchOf } from "@/lib/staff/query";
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

/** Where each applicant's application stands, from the review lists (D157: the same rules). */
type Waiting = { person: Set<string>; bank: Set<string>; car: Set<string>; complete: boolean };

/** What the status chip alone does not say. */
function statusNotes(driver: Driver, waiting: Waiting | undefined) {
  if (shownStage(driver) === "applied")
    return [
      appliedNote(
        driver,
        waiting && {
          person: waiting.person.has(driver.id),
          bank: waiting.bank.has(driver.id),
          car: waiting.car.has(driver.id),
          complete: waiting.complete,
        },
      ),
    ];
  if (driver.stage === "approved") return [login(driver)];
  return stageLines(driver);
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
    tab?: string;
    fleet_offset?: string;
  }>;
}) {
  const access = await requireStaff();
  const params = await searchParams;
  const onFleets = params.tab === "fleets";
  const status = STATUSES.find((item) => item.id === params.status);
  const offset = offsetOf(params.offset);
  const fleetOffset = offsetOf(params.fleet_offset);
  const q = searchOf(params.q);
  const api = createApiClient(await getSessionToken());
  const [page, fleets] = await Promise.all([
    onFleets
      ? undefined
      : api
          .GET("/api/v1/admin/drivers", {
            params: { query: { ...status?.query, q, limit: PAGE, offset } },
          })
          .then(({ data }) => data)
          .catch(adminValueFailure),
    // Beside the drivers only to know whether there is a fleet to show a tab for.
    api
      .GET("/api/v1/admin/fleets", {
        params: { query: { limit: onFleets ? PAGE : 1, offset: onFleets ? fleetOffset : 0 } },
      })
      .then(({ data }) => data)
      .catch(adminValueFailure),
  ]);
  const waiting = page?.items.some((row) => shownStage(row) === "applied")
    ? await readWaiting(api, q)
    : undefined;
  // Each tab's link and pages keep the other list's place.
  const link = (changed: { tab?: "fleets"; offset?: number; fleet_offset?: number }) =>
    hrefWith("/admin/drivers", {
      status: status?.id,
      q,
      offset,
      fleet_offset: fleetOffset,
      ...changed,
    });
  const href = (next: number) => link({ offset: next });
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
      cell: (row) => (
        <Chip tone={DRIVER_STAGE_TONES[shownStage(row)]}>
          {DRIVER_STAGE_WORDS[shownStage(row)]}
        </Chip>
      ),
      notes: (row) => statusNotes(row, waiting),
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
            <span className="staff-sub">{job.plate}</span>
            <span className="staff-sub mt-0">
              {job.started_at ? `Since ${shortDay(job.started_at)}` : "Not started"}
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
      <header className={canResend ? "staff-head min-h-10" : "staff-head"}>
        <h1>Drivers</h1>
        {canResend && !onFleets ? (
          <Link href="/admin/drivers/new" className="staff-btn staff-btn-primary">
            Add driver
          </Link>
        ) : null}
      </header>
      {/* Fleets that couldn't be read keep their tab, which says so. */}
      {onFleets || !fleets || fleets.total ? (
        <ViewTabs
          label="Drivers and fleets"
          items={[
            { href: link({}), label: "Drivers", active: !onFleets },
            { href: link({ tab: "fleets" }), label: "Fleets", active: onFleets },
          ]}
        />
      ) : null}
      {onFleets ? (
        <Fleets
          page={fleets}
          limit={PAGE}
          offset={fleetOffset}
          hrefFor={(next) => link({ tab: "fleets", fleet_offset: next })}
          canChange={access.can("drivers.status")}
        />
      ) : (
        <>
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
              <Unavailable what="drivers" retryHref={href(offset)} />
            ) : (
              <>
                <DataTable
                  caption={status ? `${status.label} drivers` : "Drivers"}
                  columns={columns}
                  rows={page.items}
                  rowKey={(row) => row.id}
                  stack="rows"
                  empty={
                    <div className="staff-state">
                      <p>
                        {q
                          ? noMatch(q)
                          : status
                            ? "No drivers with this status."
                            : "No drivers yet."}
                      </p>
                      {/* A plate names a car, which only Cars searches. */}
                      {q ? (
                        <Link href={hrefWith("/admin/cars", { q })} className="staff-link">
                          Search cars for &lsquo;{q}&rsquo;
                        </Link>
                      ) : null}
                    </div>
                  }
                />
                <ListFoot total={page.total} limit={PAGE} offset={offset} hrefFor={href} />
              </>
            )}
          </section>
        </>
      )}
    </>
  );
}
