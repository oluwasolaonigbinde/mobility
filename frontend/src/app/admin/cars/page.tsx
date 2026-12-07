import type { Metadata } from "next";
import Link from "next/link";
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

const PAGE = 25;
const TABS = [
  { id: "all", label: "All" },
  { id: "tracking", label: "Tracking" },
  { id: "start", label: "Jobs to start" },
  { id: "offers", label: "Offers" },
  { id: "inactive", label: "Inactive 7 days" },
  { id: "expired", label: "Approval expired" },
] as const;
const STATUS: Record<string, { label: string; tone?: ChipTone }> = {
  active: { label: "Active", tone: "green" },
  pending: { label: "Waiting for approval", tone: "gold" },
  suspended: { label: "Suspended", tone: "red" },
  inactive: { label: "Retired" },
};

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
  const attention = (
    kind: "jobs_to_start" | "inactive_car" | "car_approval_expired",
    limit: number,
    from = 0,
  ) =>
    api
      .GET("/api/v1/admin/campaign-assignments", {
        params: { query: { attention: kind, limit, offset: from } },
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
  const [counts, start, inactive, expired, open] = await Promise.all([
    readSourceCounts(),
    attention("jobs_to_start", tab.id === "start" ? PAGE : 1, tab.id === "start" ? offset : 0),
    attention("inactive_car", tab.id === "inactive" ? PAGE : 1, tab.id === "inactive" ? offset : 0),
    attention(
      "car_approval_expired",
      tab.id === "expired" ? PAGE : 1,
      tab.id === "expired" ? offset : 0,
    ),
    offers,
  ]);
  const href = (id: string, extra: Record<string, string> = {}) => {
    const query = new URLSearchParams(id === "all" ? extra : { tab: id, ...extra });
    return query.size ? `/admin/cars?${query}` : "/admin/cars";
  };
  const canCancel = access.can("assignments.manage");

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
                ? countFigure(start?.total)
                : item.id === "offers"
                  ? countFigure(open?.total)
                  : item.id === "inactive"
                    ? countFigure(inactive?.total)
                    : item.id === "expired"
                      ? countFigure(expired?.total)
                      : undefined,
        }))}
      />
      {tab.id === "all" ? (
        <AllCars
          api={api}
          q={params.q?.trim().slice(0, 120) || undefined}
          status={STATUS[params.status ?? ""] ? params.status : undefined}
          offset={offset}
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
      ) : tab.id === "start" ? (
        <JobsToStart
          page={start}
          offset={offset}
          retry={href("start", offset ? { offset: String(offset) } : {})}
          hrefFor={(next) => href("start", next ? { offset: String(next) } : {})}
          canStart={canCancel}
        />
      ) : (
        <JobsWithProblem
          page={tab.id === "inactive" ? inactive : expired}
          kind={tab.id}
          offset={offset}
          retry={href(tab.id, offset ? { offset: String(offset) } : {})}
          hrefFor={(next) => href(tab.id, next ? { offset: String(next) } : {})}
          canCancel={canCancel}
        />
      )}
    </>
  );
}

async function AllCars({
  api,
  q,
  status,
  offset,
}: {
  api: ReturnType<typeof createApiClient>;
  q?: string;
  status?: string;
  offset: number;
}) {
  const page = await api
    .GET("/api/v1/admin/vehicles", {
      params: {
        query: {
          q,
          status: status as components["schemas"]["VehicleStatus"] | undefined,
          limit: PAGE,
          offset,
        },
      },
    })
    .then(({ data }) => data)
    .catch(adminValueFailure);
  const query = (next: number) => {
    const search = new URLSearchParams();
    if (q) search.set("q", q);
    if (status) search.set("status", status);
    if (next) search.set("offset", String(next));
    return search.size ? `/admin/cars?${search}` : "/admin/cars";
  };
  return (
    <>
      <TableToolbar
        label="Search cars"
        q={q ?? ""}
        searchLabel="Plate or driver"
        autoApply
        filters={[
          {
            name: "status",
            label: "Status",
            value: status,
            options: [
              { value: "", label: "All" },
              ...Object.entries(STATUS).map(([value, look]) => ({ value, label: look.label })),
            ],
          },
        ]}
        clearHref={q || status ? "/admin/cars" : undefined}
      />
      <section className="staff-surface" aria-label="All cars">
        {!page ? (
          <Unavailable retryHref={query(offset)} />
        ) : (
          <>
            <DataTable
              caption="Cars"
              rows={page.items}
              rowKey={(car) => car.id}
              stack="rows"
              empty={<Empty>{q || status ? "No cars match." : "No cars yet."}</Empty>}
              columns={[
                {
                  key: "car",
                  header: "Car",
                  cell: (car) => (
                    <>
                      <Link
                        href={`/admin/drivers/${car.driver_profile_id}?tab=cars`}
                        className="staff-row-link font-medium"
                      >
                        {car.plate_number}
                      </Link>
                      <span className="staff-sub">
                        {[car.make, car.model, car.color].filter(Boolean).join(" · ")}
                      </span>
                    </>
                  ),
                },
                {
                  key: "driver",
                  header: "Driver",
                  cell: (car) => car.driver_profile.full_name ?? NONE,
                },
                {
                  key: "campaign",
                  header: "Campaign",
                  cell: ({ current_job: job }) =>
                    job ? (
                      <>
                        <Link
                          href={`/admin/campaigns/${job.campaign_id}?tab=cars`}
                          className="staff-link"
                        >
                          {job.campaign_name}
                        </Link>
                        <span className="staff-sub">
                          {job.started_at ? `Since ${shortDay(job.started_at)}` : "Not started"}
                        </span>
                      </>
                    ) : (
                      "No campaign"
                    ),
                },
                {
                  key: "status",
                  header: "Status",
                  phone: "amount",
                  cell: (car) => {
                    const look = STATUS[car.status] ?? { label: "Unknown" };
                    return <Chip tone={look.tone}>{look.label}</Chip>;
                  },
                },
                {
                  key: "until",
                  header: "Approved until",
                  cell: (car) =>
                    car.approval_valid_until ? (
                      <span className="staff-num">
                        <span className="sm:hidden">Approved until </span>
                        {formatDate(car.approval_valid_until)}
                      </span>
                    ) : (
                      NONE
                    ),
                },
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
                  header: "Actions",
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
                  header: "Actions",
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

function JobsWithProblem({
  page,
  kind,
  offset,
  retry,
  hrefFor,
  canCancel,
}: {
  page: { items: Job[]; total: number } | undefined;
  kind: "inactive" | "expired";
  offset: number;
  retry: string;
  hrefFor: (offset: number) => string;
  canCancel: boolean;
}) {
  if (!page) return <Unavailable retryHref={retry} />;
  const now = new Date();
  const lastDrove = (job: Job) => {
    const flag = job.activity_flags?.find((item) => item.status === "open");
    const at = flag?.last_verified_activity_at;
    return at ? `${waitingFor(at, now)} ago` : "Not driven since the job started";
  };
  return (
    <section
      className="staff-surface"
      aria-label={kind === "inactive" ? "Inactive 7 days" : "Approval expired"}
    >
      <DataTable
        caption={kind === "inactive" ? "Cars inactive for 7 days" : "Cars whose approval expired"}
        rows={page.items}
        rowKey={(job) => job.id}
        stack="rows"
        empty={
          <Empty>
            {kind === "inactive" ? "Every car on a job is driving." : "No expired approvals."}
          </Empty>
        }
        columns={[
          {
            key: "car",
            header: "Car",
            cell: (job) => <span className="font-medium">{job.vehicle?.plate_number ?? "—"}</span>,
          },
          {
            key: "driver",
            header: "Driver",
            cell: (job) => (
              <Link href={`/admin/drivers/${job.driver_profile_id}`} className="staff-row-link">
                {job.driver_profile?.full_name ?? "Driver"}
              </Link>
            ),
          },
          {
            key: "campaign",
            header: "Campaign",
            cell: (job) => (
              <Link href={`/admin/campaigns/${job.campaign_id}?tab=cars`} className="staff-link">
                {job.campaign?.name ?? "Campaign"}
              </Link>
            ),
          },
          ...(kind === "inactive"
            ? [
                {
                  key: "last",
                  header: "Last drove",
                  cell: (job: Job) => {
                    const last = lastDrove(job);
                    return last.endsWith(" ago") ? (
                      <>
                        <span className="sm:hidden">Last drove </span>
                        {last}
                      </>
                    ) : (
                      last
                    );
                  },
                },
              ]
            : [
                {
                  key: "expired",
                  header: "Expired on",
                  cell: (job: Job) => (
                    <>
                      <span className="sm:hidden">Expired on </span>
                      {formatDate(job.car_approval_valid_until)}
                    </>
                  ),
                },
              ]),
          ...(canCancel
            ? [
                {
                  key: "actions",
                  header: "Actions",
                  align: "end" as const,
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
