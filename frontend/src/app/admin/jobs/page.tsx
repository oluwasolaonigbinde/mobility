import type { Metadata } from "next";
import Link from "next/link";
import { ActionDialog } from "@/components/staff/action-dialog";
import { Chip, type ChipTone } from "@/components/staff/chips";
import { DataTable, TableToolbar } from "@/components/staff/data-table";
import { NewDesignMark } from "@/components/staff/new-design-mark";
import { Empty, Unavailable } from "@/components/staff/states";
import { Pagination } from "@/components/ui/pagination";
import { adminValueFailure } from "@/lib/api/admin-read";
import { createApiClient } from "@/lib/api/client";
import type { components } from "@/lib/api/schema";
import { earlyEndLine } from "@/lib/assignments/job-end";
import {
  fittingLine,
  jobBlocker,
  TRIP_STOPS,
  TRIPS_STOPPED,
} from "@/lib/assignments/start-message";
import { getSessionToken } from "@/lib/auth/session";
import { requireStaff } from "@/lib/staff/access";
import { countFigure, shortDay, waitingFor } from "@/lib/staff/format";
import { NONE } from "@/lib/staff/none";
import { startJobAction } from "../assignments/actions";
import { JobCancelDialog } from "../assignments/job-cancel-dialog";

export const metadata: Metadata = { title: "Jobs" };

type Job = components["schemas"]["CampaignAssignmentRead"];
type Readiness = components["schemas"]["AssignmentReadinessRead"];
type ListQuery = {
  scope?: "current" | "open_offers" | "running";
  attention?: "jobs_to_fit" | "jobs_to_start" | "inactive_car" | "car_approval_expired";
};

const PAGE = 25;
/** The Status choices, in menu order: each is one read of the jobs list. */
const LISTS = {
  "": { label: "All current", query: { scope: "current" }, empty: "No current jobs." },
  offer_sent: {
    label: "Offer sent",
    query: { scope: "open_offers" },
    empty: "No offers waiting for an answer.",
    counted: true,
  },
  to_fit: {
    label: "To fit",
    query: { attention: "jobs_to_fit" },
    empty: "No jobs are waiting to be fitted.",
    counted: true,
  },
  to_start: {
    label: "Ready to start",
    query: { attention: "jobs_to_start" },
    empty: "No jobs are ready to start.",
    counted: true,
  },
  running: { label: "Running", query: { scope: "running" }, empty: "No jobs running." },
  not_driving: {
    label: "Not driving 7+ days",
    query: { attention: "inactive_car" },
    empty: "Every car on a running job is driving.",
    counted: true,
  },
  car_approval_expired: {
    label: "Car approval expired",
    query: { attention: "car_approval_expired" },
    empty: "No running job has a car whose approval expired.",
    counted: true,
  },
} satisfies Record<string, { label: string; query: ListQuery; empty: string; counted?: true }>;
type List = keyof typeof LISTS;
const isList = (value: string | undefined): value is List =>
  value !== undefined && Object.hasOwn(LISTS, value);

/** What a row says: its state, one line about it, and the next step (never the same words). */
interface RowState {
  chip: string;
  tone?: ChipTone;
  line?: string;
  action?: "withdraw" | "start" | "remove";
}

function rowState(job: Job, list: List, readiness: Readiness | undefined, now: Date): RowState {
  if (list === "car_approval_expired") {
    const ended = shortDay(job.car_approval_valid_until);
    return {
      chip: "Car approval expired",
      tone: "red",
      line: ended ? `Ended ${ended}` : undefined,
      action: "remove",
    };
  }
  if (job.fitting?.fit_by) {
    const { late } = job.fitting;
    return {
      chip: late ? "Late" : "To fit",
      tone: late ? "red" : "gold",
      line: fittingLine(job.fitting),
    };
  }
  const flag = job.activity_flags?.find(
    (item) => item.flag_type === "inactivity" && item.status === "open",
  );
  // A job on a paused campaign says so first (D187), keeping its own second line.
  const paused = job.status === "active" && job.campaign?.status === "paused";
  const stopped = job.trips_stopped_by ? TRIP_STOPS[job.trips_stopped_by] : undefined;
  if (list === "not_driving" || (job.status === "active" && flag)) {
    const drove = waitingFor(flag?.last_verified_activity_at, now);
    return {
      chip: paused ? "Campaign paused" : stopped ? TRIPS_STOPPED : "Not driving",
      tone: stopped ? "red" : "gold",
      line: [
        stopped,
        drove ? `Last drove ${drove.toLowerCase()} ago` : "Not driven since the job started",
      ]
        .filter(Boolean)
        .join(" · "),
      action: "remove",
    };
  }
  if (job.status === "offered") {
    const expires = shortDay(job.expires_at);
    return {
      chip: "Offer sent",
      line: expires ? `Expires ${expires}` : undefined,
      action: "withdraw",
    };
  }
  if (job.status === "accepted") {
    if (!readiness)
      return { chip: "Accepted", tone: "gold", line: "Couldn't check if it can start" };
    if (!readiness.ready) return { chip: "Accepted", tone: "gold", line: jobBlocker(readiness) };
    const approved = shortDay(job.photos_approved_at);
    return {
      chip: "Accepted",
      tone: "gold",
      line: approved ? `Photos approved ${approved}` : "Photos approved",
      action: "start",
    };
  }
  if (job.status === "active") {
    const since = shortDay(job.activated_at);
    if (stopped) return { chip: TRIPS_STOPPED, tone: "red", line: stopped };
    const line = since ? `Since ${since}` : undefined;
    return paused
      ? { chip: "Campaign paused", tone: "gold", line }
      : { chip: "Running", tone: "green", line };
  }
  return { chip: "Ended" };
}

export default async function JobsPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string; status?: string; offset?: string }>;
}) {
  const access = await requireStaff();
  const params = await searchParams;
  const list: List = isList(params.status) ? params.status : "";
  const offset = Math.max(0, Math.floor(Number(params.offset) || 0));
  const q = params.q?.trim().slice(0, 120) || undefined;
  const canManage = access.can("assignments.manage");
  const api = createApiClient(await getSessionToken());
  const read = (query: ListQuery, limit: number, from: number, search?: string) =>
    api
      .GET("/api/v1/admin/campaign-assignments", {
        params: { query: { ...query, ...(search ? { q: search } : {}), limit, offset: from } },
      })
      .then(({ data }) => data)
      .catch(adminValueFailure);
  const listed = read(LISTS[list].query, PAGE, offset, q);
  // The counts in the Status labels count the jobs each choice would list, with the search.
  const counted = (Object.keys(LISTS) as List[]).filter(
    (id) => "counted" in LISTS[id] && LISTS[id].counted,
  );
  const [page, ...totals] = await Promise.all([
    listed,
    ...counted.map((id) => (id === list ? listed : read(LISTS[id].query, 1, 0, q))),
  ]);
  const count = new Map(counted.map((id, index) => [id, countFigure(totals[index]?.total)]));

  // Start job is offered only when the server says the job can start now; otherwise the
  // row says what it waits for, so the refusal is never met by pressing the button.
  const readiness = new Map(
    await Promise.all(
      (page?.items ?? [])
        .filter((job) => job.status === "accepted" && !job.fitting?.fit_by)
        .map(async (job) => {
          const ready =
            job.readiness ??
            (await api
              .GET("/api/v1/admin/campaign-assignments/{assignment_id}/readiness", {
                params: { path: { assignment_id: job.id } },
              })
              .then(({ data }) => data)
              .catch(adminValueFailure));
          return [job.id, ready] as const;
        }),
    ),
  );
  const query = (next: number) => {
    const search = new URLSearchParams();
    if (q) search.set("q", q);
    if (list) search.set("status", list);
    if (next) search.set("offset", String(next));
    return search.size ? `/admin/jobs?${search}` : "/admin/jobs";
  };
  const now = new Date();
  const action = (job: Job, state: RowState) => {
    if (!canManage || !state.action) return null;
    if (state.action === "start")
      return (
        <ActionDialog
          label="Start job"
          variant="link"
          title={`Start ${job.driver_profile?.full_name ?? "this"}'s job?`}
          confirmLabel="Start job"
          action={startJobAction}
          hidden={{ assignment_id: job.id }}
        />
      );
    // The dialog words itself by the job's status: Withdraw offer, or Remove from campaign.
    return (
      <JobCancelDialog
        job={{
          id: job.id,
          status: job.status,
          driver: job.driver_profile?.full_name,
          plate: job.vehicle?.plate_number,
          campaign: job.campaign?.name,
        }}
      />
    );
  };

  return (
    <>
      <header className="staff-head">
        <div className="min-w-0">
          <h1>Jobs</h1>
          <p className="staff-head-line">A job is one car on one campaign.</p>
        </div>
      </header>
      <TableToolbar
        label="Search jobs"
        q={q ?? ""}
        searchLabel="Driver, plate or campaign"
        autoApply
        filters={[
          {
            name: "status",
            label: "Status",
            value: list,
            options: (Object.keys(LISTS) as List[]).map((id) => {
              const total = count.get(id);
              return {
                value: id,
                label: total ? `${LISTS[id].label} (${total})` : LISTS[id].label,
              };
            }),
          },
        ]}
        clearHref={q || list ? "/admin/jobs" : undefined}
      />
      <section className="staff-surface" aria-label={LISTS[list].label}>
        {!page ? (
          <Unavailable retryHref={query(offset)} />
        ) : (
          <>
            <DataTable<Job>
              caption="Jobs"
              rows={page.items}
              rowKey={(job) => job.id}
              stack="rows"
              empty={<Empty>{q ? "No jobs match." : LISTS[list].empty}</Empty>}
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
                {
                  key: "car",
                  header: "Car",
                  cell: (job) => (
                    <span className="whitespace-nowrap">{job.vehicle?.plate_number ?? NONE}</span>
                  ),
                },
                {
                  key: "campaign",
                  header: "Campaign",
                  cell: (job) => (
                    <Link
                      href={`/admin/campaigns/${job.campaign_id}?tab=cars`}
                      className="staff-link"
                    >
                      {job.campaign?.name ?? "Campaign"}
                    </Link>
                  ),
                },
                {
                  key: "status",
                  header: "Status",
                  phone: "amount",
                  cell: (job) => {
                    const state = rowState(job, list, readiness.get(job.id), now);
                    const early = earlyEndLine(job);
                    return (
                      <>
                        <Chip tone={state.tone}>{state.chip}</Chip>
                        {state.line ? <span className="staff-sub">{state.line}</span> : null}
                        {early ? <span className="staff-sub">{early}</span> : null}
                        {/* A first wrap's own line already names the design to fit. */}
                        {job.fitting?.fit_by ? null : <NewDesignMark fitting={job.fitting} />}
                      </>
                    );
                  },
                },
                {
                  key: "action",
                  header: "Action",
                  align: "end",
                  cell: (job) => action(job, rowState(job, list, readiness.get(job.id), now)),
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
