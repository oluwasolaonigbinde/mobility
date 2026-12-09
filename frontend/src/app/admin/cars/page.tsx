import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import { ActionDialog, DialogField } from "@/components/staff/action-dialog";
import { Chip, type ChipTone } from "@/components/staff/chips";
import { DataTable, TableToolbar } from "@/components/staff/data-table";
import { Empty, Unavailable } from "@/components/staff/states";
import { Pagination } from "@/components/ui/pagination";
import { ViewTabs } from "@/components/ui/tabs";
import { adminValueFailure } from "@/lib/api/admin-read";
import { createApiClient } from "@/lib/api/client";
import type { components } from "@/lib/api/schema";
import { formatDate } from "@/lib/format";
import { getSessionToken } from "@/lib/auth/session";
import { alertLabel } from "@/lib/payouts/automatic";
import { requireStaff } from "@/lib/staff/access";
import { readSourceCounts, sourceCount } from "@/lib/staff/counts";
import { jobBlocker } from "@/lib/assignments/start-message";
import { countFigure, shortDay, waitingFor } from "@/lib/staff/format";
import { NONE } from "@/lib/staff/none";
import { readQuietTrips } from "@/lib/staff/trips";
import { startJobAction } from "../assignments/actions";
import { JobCancelDialog } from "../assignments/job-cancel-dialog";
import { followUpAlertAction } from "../alert-actions";
import { trackingAlert } from "../work-queue";

export const metadata: Metadata = { title: "Cars" };

type Job = components["schemas"]["CampaignAssignmentRead"];
type Car = components["schemas"]["AdminVehicleListResponse"]["items"][number];

const PAGE = 25;
const TABS = [
  { id: "cars", label: "Cars" },
  { id: "tracking", label: "Tracking" },
  { id: "start", label: "Jobs to start" },
  { id: "offers", label: "Offers" },
] as const;
const STATUS: Record<string, { label: string; tone?: ChipTone }> = {
  active: { label: "Active", tone: "green" },
  pending: { label: "Waiting for approval", tone: "gold" },
  suspended: { label: "Suspended", tone: "red" },
  inactive: { label: "Retired" },
};
/** The Status choices that are not a car status: one approval window and two job conditions. */
const EXPIRING = { value: "expiring", label: "Approval ends in 14 days", days: 14 } as const;
const JOB_LISTS = {
  expired: {
    label: "Approval expired",
    attention: "car_approval_expired",
    tone: "red",
    empty: "No expired approvals.",
  },
  inactive_7_days: {
    label: "Inactive 7 days",
    attention: "inactive_car",
    tone: "gold",
    empty: "Every car on a job is driving.",
  },
} as const;
type JobList = keyof typeof JOB_LISTS;
const isJobList = (value: string | undefined): value is JobList =>
  value === "expired" || value === "inactive_7_days";

export default async function CarsPage({
  searchParams,
}: {
  searchParams: Promise<{ tab?: string; q?: string; status?: string; offset?: string }>;
}) {
  const access = await requireStaff();
  const params = await searchParams;
  const tab = TABS.find((item) => item.id === params.tab) ?? TABS[0];
  const offset = Math.max(0, Math.floor(Number(params.offset) || 0));
  const api = createApiClient(await getSessionToken());
  const start = api
    .GET("/api/v1/admin/campaign-assignments", {
      params: {
        query: {
          attention: "jobs_to_start",
          limit: tab.id === "start" ? PAGE : 1,
          offset: tab.id === "start" ? offset : 0,
        },
      },
    })
    .then(({ data }) => data)
    .catch(adminValueFailure);
  // Offers not yet answered and not expired, on a campaign neither ended nor cancelled: the
  // same rule as the Operations figure "Offers waiting", so the two always match.
  const offers = api
    .GET("/api/v1/admin/campaign-assignments", {
      params: {
        query: {
          scope: "open_offers",
          limit: tab.id === "offers" ? PAGE : 1,
          offset: tab.id === "offers" ? offset : 0,
        },
      },
    })
    .then(({ data }) => data)
    .catch(adminValueFailure);
  const [counts, jobs, open] = await Promise.all([readSourceCounts(), start, offers]);
  const href = (id: string, extra: Record<string, string> = {}) => {
    const query = new URLSearchParams(id === "cars" ? extra : { tab: id, ...extra });
    return query.size ? `/admin/cars?${query}` : "/admin/cars";
  };
  const canCancel = access.can("assignments.manage");
  const status =
    STATUS[params.status ?? ""] || params.status === EXPIRING.value || isJobList(params.status)
      ? params.status
      : undefined;

  return (
    <>
      <header className="staff-head">
        <h1>Cars</h1>
      </header>
      <ViewTabs
        fit
        label="Cars"
        items={TABS.map((item) => ({
          href: href(item.id),
          label: item.label,
          active: item.id === tab.id,
          count:
            item.id === "tracking"
              ? sourceCount(counts, "tracking_alerts")
              : item.id === "start"
                ? countFigure(jobs?.total)
                : item.id === "offers"
                  ? countFigure(open?.total)
                  : undefined,
        }))}
      />
      {tab.id === "cars" ? (
        <CarList
          api={api}
          q={params.q?.trim().slice(0, 120) || undefined}
          status={status}
          offset={offset}
          canCancel={canCancel}
        />
      ) : tab.id === "tracking" ? (
        <Tracking
          api={api}
          canResolve={access.can("campaigns.operate")}
          offset={offset}
          hrefFor={(next) => href("tracking", next ? { offset: String(next) } : {})}
        />
      ) : tab.id === "offers" ? (
        <Offers
          page={open}
          offset={offset}
          retry={href("offers", offset ? { offset: String(offset) } : {})}
          hrefFor={(next) => href("offers", next ? { offset: String(next) } : {})}
          canWithdraw={canCancel}
        />
      ) : (
        <JobsToStart
          page={jobs}
          offset={offset}
          retry={href("start", offset ? { offset: String(offset) } : {})}
          hrefFor={(next) => href("start", next ? { offset: String(next) } : {})}
          canStart={canCancel}
        />
      )}
    </>
  );
}

/** One row of the Cars table, whether it comes from the car list or a job list. */
interface CarRow {
  id: string;
  car: ReactNode;
  driver: ReactNode;
  campaign: ReactNode;
  status: ReactNode;
  until: ReactNode;
  action: ReactNode;
}

function approvedUntil(at: string | null | undefined) {
  return at ? (
    <span className="staff-num">
      <span className="sm:hidden">Approved until </span>
      {formatDate(at)}
    </span>
  ) : (
    NONE
  );
}

function carRow(car: Car): CarRow {
  const look = STATUS[car.status] ?? { label: "Unknown" };
  const job = car.current_job;
  return {
    id: car.id,
    car: (
      <>
        <Link
          href={`/admin/drivers/${car.driver_profile_id}?tab=cars`}
          className="staff-row-link font-medium whitespace-nowrap"
        >
          {car.plate_number}
        </Link>
        <span className="staff-sub">
          {[car.make, car.model, car.color].filter(Boolean).join(" · ")}
        </span>
      </>
    ),
    driver: car.driver_profile.full_name ?? NONE,
    campaign: job ? (
      <>
        <Link href={`/admin/campaigns/${job.campaign_id}?tab=cars`} className="staff-link">
          {job.campaign_name}
        </Link>
        <span className="staff-sub">
          {job.started_at ? `Since ${shortDay(job.started_at)}` : "Not started"}
        </span>
      </>
    ) : (
      "No campaign"
    ),
    status: <Chip tone={look.tone}>{look.label}</Chip>,
    until: approvedUntil(car.approval_valid_until),
    action: null,
  };
}

function jobRow(job: Job, list: JobList, canCancel: boolean, now: Date): CarRow {
  const look = JOB_LISTS[list];
  const flag = job.activity_flags?.find((item) => item.status === "open");
  const drove = flag?.last_verified_activity_at;
  return {
    id: job.id,
    car: <span className="font-medium whitespace-nowrap">{job.vehicle?.plate_number ?? NONE}</span>,
    driver: (
      <Link href={`/admin/drivers/${job.driver_profile_id}`} className="staff-row-link">
        {job.driver_profile?.full_name ?? "Driver"}
      </Link>
    ),
    campaign: (
      <Link href={`/admin/campaigns/${job.campaign_id}?tab=cars`} className="staff-link">
        {job.campaign?.name ?? "Campaign"}
      </Link>
    ),
    status: (
      <>
        <Chip tone={look.tone}>{look.label}</Chip>
        {list === "inactive_7_days" ? (
          <span className="staff-sub">
            {drove
              ? `Last drove ${waitingFor(drove, now)} ago`
              : "Not driven since the job started"}
          </span>
        ) : null}
      </>
    ),
    until: list === "expired" ? approvedUntil(job.car_approval_valid_until) : NONE,
    action: canCancel ? (
      <JobCancelDialog
        job={{
          id: job.id,
          status: job.status,
          driver: job.driver_profile?.full_name,
          plate: job.vehicle?.plate_number,
          campaign: job.campaign?.name,
        }}
      />
    ) : null,
  };
}

async function CarList({
  api,
  q,
  status,
  offset,
  canCancel,
}: {
  api: ReturnType<typeof createApiClient>;
  q?: string;
  status?: string;
  offset: number;
  canCancel: boolean;
}) {
  const list = isJobList(status) ? status : undefined;
  const jobsRead = (kind: JobList, limit: number, from: number, search?: string) =>
    api
      .GET("/api/v1/admin/campaign-assignments", {
        params: { query: { attention: JOB_LISTS[kind].attention, q: search, limit, offset: from } },
      })
      .then(({ data }) => data)
      .catch(adminValueFailure);
  const listed = list ? jobsRead(list, PAGE, offset, q) : undefined;
  // The two job counts in the Status labels count every such job, whatever the search.
  const count = (kind: JobList) => (list === kind && !q ? listed! : jobsRead(kind, 1, 0));
  const cars = list
    ? undefined
    : api
        .GET("/api/v1/admin/vehicles", {
          params: {
            query: {
              q,
              ...(status === EXPIRING.value
                ? { approval_ends_within_days: EXPIRING.days }
                : { status: status as components["schemas"]["VehicleStatus"] | undefined }),
              limit: PAGE,
              offset,
            },
          },
        })
        .then(({ data }) => data)
        .catch(adminValueFailure);
  const [expired, inactive, jobs, vehicles] = await Promise.all([
    count("expired"),
    count("inactive_7_days"),
    listed,
    cars,
  ]);
  const totals: Record<JobList, number | undefined> = {
    expired: countFigure(expired?.total),
    inactive_7_days: countFigure(inactive?.total),
  };
  const now = new Date();
  const page: { rows: CarRow[]; total: number } | undefined = list
    ? jobs && {
        rows: jobs.items.map((job) => jobRow(job, list, canCancel, now)),
        total: jobs.total,
      }
    : vehicles && { rows: vehicles.items.map(carRow), total: vehicles.total };
  const query = (next: number) => {
    const search = new URLSearchParams();
    if (q) search.set("q", q);
    if (status) search.set("status", status);
    if (next) search.set("offset", String(next));
    return search.size ? `/admin/cars?${search}` : "/admin/cars";
  };
  const options = [
    { value: "", label: "All" },
    ...Object.entries(STATUS).map(([value, look]) => ({ value, label: look.label })),
    { value: EXPIRING.value, label: EXPIRING.label },
    ...(Object.keys(JOB_LISTS) as JobList[]).map((value) => ({
      value,
      label: totals[value]
        ? `${JOB_LISTS[value].label} (${totals[value]})`
        : JOB_LISTS[value].label,
    })),
  ];
  const chosen = options.find((option) => option.value === (status ?? ""));
  const empty = q
    ? "No cars match."
    : list
      ? JOB_LISTS[list].empty
      : status === EXPIRING.value
        ? "No approvals end in the next 14 days."
        : status
          ? "No cars match."
          : "No cars yet.";
  return (
    <>
      <TableToolbar
        label="Search cars"
        q={q ?? ""}
        searchLabel={list ? "Plate, driver or campaign" : "Plate, make or model"}
        autoApply
        filters={[{ name: "status", label: "Status", value: status, options }]}
        clearHref={q || status ? "/admin/cars" : undefined}
      />
      <section
        className="staff-surface"
        aria-label={
          status ? (list ? JOB_LISTS[list].label : (chosen?.label ?? "Cars")) : "All cars"
        }
      >
        {!page ? (
          <Unavailable retryHref={query(offset)} />
        ) : (
          <>
            <DataTable
              caption="Cars"
              rows={page.rows}
              rowKey={(row) => row.id}
              stack="rows"
              empty={<Empty>{empty}</Empty>}
              columns={[
                { key: "car", header: "Car", cell: (row) => row.car },
                { key: "driver", header: "Driver", cell: (row) => row.driver },
                { key: "campaign", header: "Campaign", cell: (row) => row.campaign },
                { key: "status", header: "Status", phone: "amount", cell: (row) => row.status },
                { key: "until", header: "Approved until", cell: (row) => row.until },
                { key: "action", header: "Action", align: "end", cell: (row) => row.action },
              ]}
            />
            <div className="px-4 pb-4 sm:px-6">
              <Pagination total={page.total} limit={PAGE} offset={offset} hrefFor={query} />
            </div>
          </>
        )}
      </section>
    </>
  );
}

async function Tracking({
  api,
  canResolve,
  offset,
  hrefFor,
}: {
  api: ReturnType<typeof createApiClient>;
  canResolve: boolean;
  /** Pages the trips not reporting. */
  offset: number;
  hrefFor: (offset: number) => string;
}) {
  // The trips not reporting come from the trips read itself: they stay listed while they
  // are quiet, whether or not an alert about them is still open.
  const [alerts, quiet] = await Promise.all([
    api
      .GET("/api/v1/admin/payouts/automatic/alerts", {
        params: {
          query: { alert_status: "open", department: "operations", oldest_first: true, limit: 25 },
        },
      })
      .then(({ data }) => data?.items)
      .catch(adminValueFailure),
    readQuietTrips(api, PAGE, offset).catch(adminValueFailure),
  ]);
  if (!alerts && !quiet) return <Unavailable retryHref={hrefFor(offset)} />;
  const now = new Date();
  const quietAlert = alerts?.find((alert) => alert.list === "trips_not_reporting");
  const others = (alerts ?? []).filter((alert) => alert !== quietAlert);
  const resolve = (alertId: string) =>
    canResolve ? (
      <ActionDialog
        label="Mark followed up"
        variant="secondary"
        title="Mark followed up"
        confirmLabel="Mark followed up"
        action={followUpAlertAction}
        hidden={{ alert_id: alertId }}
      >
        <DialogField label="What did you do about it?">
          <textarea name="note" required minLength={3} maxLength={500} />
        </DialogField>
      </ActionDialog>
    ) : null;
  return (
    <div className="grid gap-6">
      {/* Two measures on one tab: the tab's number and the table are not the same count. */}
      <p className="staff-note staff-surface">
        The number on this tab counts open tracking alerts. The table lists every trip not reporting
        its location now, whether or not an alert names it.
      </p>
      {!alerts ? (
        <Unavailable retryHref={hrefFor(offset)}>Couldn&apos;t load alerts</Unavailable>
      ) : null}
      {others.map((alert) => {
        const words = trackingAlert(alert);
        return (
          <section
            key={alert.id}
            className="staff-surface"
            aria-label={words?.name ?? alertLabel(alert.kind)}
          >
            <div className="staff-panel-head">
              <div className="min-w-0">
                <h2>{words?.name ?? alertLabel(alert.kind)}</h2>
                <p className="text-muted text-sm">
                  Raised {waitingFor(alert.created_at, now)?.toLowerCase()} ago
                </p>
              </div>
              {resolve(alert.id)}
            </div>
            {words?.reason ? <p className="staff-note">{words.reason}</p> : null}
          </section>
        );
      })}
      <section className="staff-surface" aria-label="Trips not reporting">
        <div className="staff-panel-head">
          <div className="min-w-0">
            <h2>Trips not reporting</h2>
            {quietAlert ? (
              <p className="text-muted text-sm">
                {trackingAlert(quietAlert)?.name ?? alertLabel(quietAlert.kind)} · raised{" "}
                {waitingFor(quietAlert.created_at, now)?.toLowerCase()} ago
              </p>
            ) : null}
          </div>
          {quietAlert ? resolve(quietAlert.id) : null}
        </div>
        {!quiet ? (
          <Unavailable retryHref={hrefFor(offset)} />
        ) : (
          <>
            <DataTable
              caption="Trips not reporting"
              rows={quiet.items}
              rowKey={(trip) => trip.id}
              stack="rows"
              empty={<Empty>Every trip is reporting its location.</Empty>}
              columns={[
                {
                  key: "driver",
                  header: "Driver",
                  cell: (trip) => (
                    <Link
                      href={`/admin/drivers/${trip.driver_profile_id}?tab=trips`}
                      className="staff-row-link"
                    >
                      {trip.driver_name ?? "Driver"}
                    </Link>
                  ),
                },
                { key: "car", header: "Car", cell: (trip) => trip.vehicle_plate ?? NONE },
                {
                  key: "campaign",
                  header: "Campaign",
                  cell: (trip) => (
                    <Link href={`/admin/campaigns/${trip.campaign_id}`} className="staff-link">
                      {trip.campaign_name ?? "Campaign"}
                    </Link>
                  ),
                },
                {
                  key: "started",
                  header: "Started",
                  cell: (trip) =>
                    trip.started_at ? (
                      <>
                        <span className="sm:hidden">Started </span>
                        {shortDay(trip.started_at)}
                      </>
                    ) : (
                      NONE
                    ),
                },
                {
                  key: "last",
                  header: "Last location",
                  cell: (trip) => (
                    <>
                      <span className="sm:hidden">Last location </span>
                      {trip.last_location_at
                        ? `${waitingFor(trip.last_location_at, now)} ago`
                        : "None"}
                    </>
                  ),
                },
              ]}
            />
            <div className="px-4 pb-4 sm:px-6">
              <Pagination total={quiet.total} limit={PAGE} offset={offset} hrefFor={hrefFor} />
            </div>
          </>
        )}
      </section>
    </div>
  );
}

function Offers({
  page,
  offset,
  retry,
  hrefFor,
  canWithdraw,
}: {
  page: { items: Job[]; total: number } | undefined;
  offset: number;
  retry: string;
  hrefFor: (offset: number) => string;
  canWithdraw: boolean;
}) {
  if (!page) return <Unavailable retryHref={retry} />;
  return (
    <section className="staff-surface" aria-label="Offers">
      <DataTable
        caption="Offers waiting for an answer"
        rows={page.items}
        rowKey={(job) => job.id}
        stack="rows"
        empty={<Empty>No offers waiting for an answer.</Empty>}
        columns={[
          {
            key: "driver",
            header: "Driver",
            cell: (job) => (
              <Link
                href={`/admin/drivers/${job.driver_profile_id}?tab=jobs`}
                className="staff-row-link"
              >
                {job.driver_profile?.full_name ?? "Driver"}
              </Link>
            ),
          },
          { key: "car", header: "Car", cell: (job) => job.vehicle?.plate_number ?? NONE },
          {
            key: "campaign",
            header: "Campaign",
            cell: (job) => (
              <Link href={`/admin/campaigns/${job.campaign_id}?tab=cars`} className="staff-link">
                {job.campaign?.name ?? "Campaign"}
              </Link>
            ),
          },
          {
            key: "sent",
            header: "Sent",
            cell: (job) => (
              <span className="staff-num">
                <span className="sm:hidden">Sent </span>
                {shortDay(job.offered_at) ?? NONE}
              </span>
            ),
          },
          {
            key: "expires",
            header: "Expires",
            cell: (job) =>
              job.expires_at ? (
                <span className="staff-num">
                  <span className="sm:hidden">Expires </span>
                  {shortDay(job.expires_at)}
                </span>
              ) : (
                NONE
              ),
          },
          ...(canWithdraw
            ? [
                {
                  key: "actions",
                  header: "Action",
                  align: "end" as const,
                  // The campaign's Cars tab offers the same Withdraw offer.
                  cell: (job: Job) => (
                    <JobCancelDialog
                      job={{
                        id: job.id,
                        status: job.status,
                        driver: job.driver_profile?.full_name,
                        plate: job.vehicle?.plate_number,
                        campaign: job.campaign?.name,
                      }}
                    />
                  ),
                },
              ]
            : []),
        ]}
      />
      <div className="px-4 pb-4 sm:px-6">
        <Pagination total={page.total} limit={PAGE} offset={offset} hrefFor={hrefFor} />
      </div>
    </section>
  );
}

function JobsToStart({
  page,
  offset,
  retry,
  hrefFor,
  canStart,
}: {
  page: { items: Job[]; total: number } | undefined;
  offset: number;
  retry: string;
  hrefFor: (offset: number) => string;
  canStart: boolean;
}) {
  if (!page) return <Unavailable retryHref={retry} />;
  return (
    <section className="staff-surface" aria-label="Jobs to start">
      <DataTable
        caption="Jobs to start"
        rows={page.items}
        rowKey={(job) => job.id}
        stack="rows"
        empty={<Empty>No jobs waiting to start.</Empty>}
        columns={[
          {
            key: "campaign",
            header: "Campaign",
            cell: (job) => (
              <Link
                href={`/admin/campaigns/${job.campaign_id}?tab=cars`}
                className="staff-row-link"
              >
                {job.campaign?.name ?? "Campaign"}
              </Link>
            ),
          },
          {
            key: "driver",
            header: "Driver",
            cell: (job) => job.driver_profile?.full_name ?? "Driver",
          },
          { key: "car", header: "Car", cell: (job) => job.vehicle?.plate_number ?? NONE },
          {
            key: "approved",
            header: "Photos approved",
            cell: (job) =>
              job.photos_approved_at ? (
                <span className="staff-num">
                  <span className="sm:hidden">Photos approved </span>
                  {shortDay(job.photos_approved_at)}
                </span>
              ) : (
                NONE
              ),
          },
          {
            key: "reason",
            header: "Waiting on",
            cell: (job) =>
              job.readiness?.ready ? (
                <Chip tone="green">Ready to start</Chip>
              ) : (
                jobBlocker(job.readiness)
              ),
          },
          ...(canStart
            ? [
                {
                  key: "actions",
                  header: "Action",
                  align: "end" as const,
                  cell: (job: Job) =>
                    job.readiness?.ready ? (
                      <ActionDialog
                        label="Start job"
                        variant="link"
                        title={`Start ${job.driver_profile?.full_name ?? "this"}'s job?`}
                        confirmLabel="Start job"
                        action={startJobAction}
                        hidden={{ assignment_id: job.id }}
                      />
                    ) : null,
                },
              ]
            : []),
        ]}
      />
      <div className="px-4 pb-4 sm:px-6">
        <Pagination total={page.total} limit={PAGE} offset={offset} hrefFor={hrefFor} />
      </div>
    </section>
  );
}
