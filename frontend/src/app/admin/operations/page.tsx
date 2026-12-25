import type { Metadata } from "next";
import Link from "next/link";
import { PortalIcon } from "@/components/brand/portal-icon";
import { Chip } from "@/components/staff/chips";
import { DataTable } from "@/components/staff/data-table";
import { FiguresBand } from "@/components/staff/figures-band";
import { Empty, Unavailable } from "@/components/staff/states";
import { workspaceAccess } from "@/components/staff/workspace-access";
import { Pagination } from "@/components/ui/pagination";
import { FilterChips } from "@/components/ui/tabs";
import { adminValueFailure } from "@/lib/api/admin-read";
import { createApiClient } from "@/lib/api/client";
import { getSessionToken } from "@/lib/auth/session";
import { readSourceCounts, sourceCount } from "@/lib/staff/counts";
import { countFigure, plural, runningCarsNote, shortDay } from "@/lib/staff/format";
import { sumSources, WORK_SOURCES } from "@/lib/staff/workspaces";
import { readOldestAcross, readQueueSource, type QueueTask } from "../work-queue";

export const metadata: Metadata = { title: "Dashboard" };

const PAGE = 25;
const SOURCES = [
  "campaigns",
  "changes",
  "cancellation_requests",
  "designs_to_print",
  "jobs_to_fit",
  "jobs_to_start",
  "tracking_alerts",
] as const;
/** Each row's type, in the words Campaigns > To decide uses for the same requests. */
const TYPE: Record<string, string> = {
  campaigns: "Approval",
  changes: "Change",
  cancellation_requests: "Cancellation",
  designs_to_print: "New design to print",
  jobs_to_fit: "Job to fit",
  jobs_to_start: "Job to start",
  tracking_alerts: "Tracking alert",
};
const dayKey = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Africa/Lagos",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

type Row = QueueTask & { source: string; name: string; reason: string; href: string };

async function describe(source: string, tasks: QueueTask[]): Promise<Row[]> {
  return Promise.all(tasks.map(async (task) => ({ ...task, ...(await task.describe()), source })));
}

export default async function OperationsDashboard({
  searchParams,
}: {
  searchParams: Promise<{ source?: string; offset?: string }>;
}) {
  const { refusal } = await workspaceAccess("operations");
  if (refusal) return refusal;
  const params = await searchParams;
  const selected = SOURCES.find((id) => id === params.source);
  const offset = Math.max(0, Math.floor(Number(params.offset) || 0));
  const api = createApiClient(await getSessionToken());
  const attention = (kind: "inactive_car" | "car_approval_expired") =>
    api
      .GET("/api/v1/admin/campaign-assignments", {
        params: { query: { attention: kind, limit: 1 } },
      })
      .then(({ data }) => countFigure(data?.total))
      .catch(adminValueFailure);

  const [summary, counts, all, one, week, inactive, expired] = await Promise.all([
    api
      .GET("/api/v1/admin/operations-summary")
      .then(({ data }) => data?.figures)
      .catch(adminValueFailure),
    readSourceCounts(),
    selected ? undefined : readOldestAcross(SOURCES, PAGE),
    selected ? readQueueSource(selected, PAGE, offset) : undefined,
    api
      .GET("/api/v1/admin/campaigns", {
        params: { query: { starts_or_ends_within_days: 7, limit: 100 } },
      })
      .then(({ data }) => data?.items)
      .catch(adminValueFailure),
    attention("inactive_car"),
    attention("car_approval_expired"),
  ]);

  let rows: Row[] | undefined;
  let rowsTotal = 0;
  // With All chosen, how many rows wait across every kind: said only when every kind was read.
  try {
    if (selected) {
      if (one) {
        rows = await describe(selected, one.items);
        rowsTotal = one.total;
      }
    } else if (all) {
      rows = (
        await Promise.all(all.map((read) => (read.read ? describe(read.id, read.read.items) : [])))
      )
        .flat()
        .sort((a, b) => Date.parse(a.at) - Date.parse(b.at) || a.key.localeCompare(b.key))
        .slice(0, PAGE);
    }
  } catch (error) {
    rows = adminValueFailure(error);
  }
  const failed = (all ?? [])
    .filter((read) => !read.read)
    .map((read) => WORK_SOURCES[read.id]!.label);
  const allTotal =
    all && !failed.length ? all.reduce((sum, read) => sum + read.read!.total, 0) : undefined;
  // Not in the list or its counts: each opens its own filter on Jobs.
  const carsToCheck = [
    { href: "/admin/jobs?status=not_driving", label: "Not driving for 7+ days", count: inactive },
    {
      href: "/admin/jobs?status=car_approval_expired",
      label: "Car approval expired",
      count: expired,
    },
  ].filter((item): item is typeof item & { count: number } => Boolean(item.count));
  const now = new Date();
  const href = (source?: string, next = 0) => {
    const query = new URLSearchParams();
    if (source) query.set("source", source);
    if (next) query.set("offset", String(next));
    return query.size ? `/admin/operations?${query}` : "/admin/operations";
  };

  const carsOnJobs = countFigure(summary?.cars_on_jobs);

  return (
    <>
      <div className="staff-skyline" aria-hidden="true" />
      <header className="staff-head">
        <h1>Dashboard</h1>
      </header>
      <div>
        {/* Totals as of now; "Cars that drove today" keeps its own day in its name. */}
        <h2 id="now" className="staff-section-title">
          Now
        </h2>
        <FiguresBand
          label="Now"
          figures={[
            {
              label: "Active campaigns",
              value: countFigure(summary?.active_campaigns),
              href: "/admin/campaigns?status=active",
            },
            {
              label: "Cars that drove today",
              value: countFigure(summary?.cars_drove_today),
              note: carsOnJobs === undefined ? undefined : runningCarsNote(carsOnJobs),
            },
            {
              label: "Drivers available",
              value: countFigure(summary?.drivers_available),
              href: "/admin/drivers?status=available",
            },
            {
              label: "Offers waiting",
              value: countFigure(summary?.offers_waiting),
              // Jobs > Offer sent lists exactly these: one rule for the figure and the list.
              href: "/admin/jobs?status=offer_sent",
            },
          ]}
        />
      </div>
      <div className="staff-cols mt-8">
        <section aria-labelledby="to-do">
          <h2 id="to-do" className="staff-section-title">
            To do
          </h2>
          <FilterChips
            label="To do"
            items={[
              {
                href: href(),
                label: "All",
                active: !selected,
                count: sumSources(counts, SOURCES),
              },
              ...SOURCES.filter((id) => id === selected || sourceCount(counts, id) !== 0).map(
                (id) => ({
                  href: href(id),
                  label: WORK_SOURCES[id]!.label,
                  active: id === selected,
                  count: sourceCount(counts, id),
                }),
              ),
            ]}
          />
          <div className="staff-surface">
            {failed.length ? (
              <Unavailable retryHref={href()}>Couldn&apos;t load {failed.join(", ")}</Unavailable>
            ) : null}
            {!rows ? (
              <Unavailable retryHref={href(selected, offset)} />
            ) : (
              <DataTable<Row>
                caption="To do"
                rows={rows}
                rowKey={(row) => row.key}
                stack="rows"
                empty={<Empty>Nothing to do.</Empty>}
                columns={[
                  { key: "kind", header: "Type", cell: (row) => TYPE[row.source] },
                  {
                    // The type says what kind of work it is; What names the campaign or driver,
                    // with a line only when it adds something (who asked, what a job waits on).
                    key: "what",
                    header: "What",
                    phone: "lead",
                    cell: (row) => (
                      <>
                        <Link href={row.href} className="staff-row-link font-medium">
                          {row.name}
                        </Link>
                        {row.reason ? <span className="staff-sub">{row.reason}</span> : null}
                      </>
                    ),
                  },
                  {
                    // Each kind starts waiting at its own event: the cell names it with its day.
                    key: "date",
                    header: "Date",
                    cell: (row) => (
                      <span className="staff-num">
                        {row.event} {shortDay(row.at)}
                      </span>
                    ),
                  },
                ]}
              />
            )}
            {!selected && rows && allTotal !== undefined && allTotal > rows.length ? (
              <p className="staff-list-foot">
                The {rows.length} oldest of {allTotal}. Choose a kind to see the rest.
              </p>
            ) : null}
            {selected && rows ? (
              <div className="px-4 pb-4 sm:px-6">
                <Pagination
                  total={rowsTotal}
                  limit={PAGE}
                  offset={offset}
                  hrefFor={(next) => href(selected, next)}
                />
              </div>
            ) : null}
          </div>
        </section>
        <div className="grid gap-8">
          <section aria-labelledby="next-week">
            <h2 id="next-week" className="staff-section-title">
              Next 7 days
            </h2>
            <div className="staff-surface">
              {!week ? <Unavailable retryHref={href()} /> : <NextWeek campaigns={week} now={now} />}
            </div>
          </section>
          {carsToCheck.length ? (
            <section aria-labelledby="jobs-to-check">
              <h2 id="jobs-to-check" className="staff-section-title">
                Jobs to check
              </h2>
              <ul className="staff-surface staff-list">
                {carsToCheck.map((item) => (
                  <li key={item.href}>
                    <Link href={item.href} className="staff-row">
                      <span className="staff-row-icon" aria-hidden="true">
                        <PortalIcon name="car" />
                      </span>
                      <span className="staff-row-title">{item.label}</span>
                      <span className="staff-row-detail">{plural(item.count, "car", "cars")}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
        </div>
      </div>
    </>
  );
}

function NextWeek({
  campaigns,
  now,
}: {
  campaigns: {
    id: string;
    name: string;
    start_at: string | null;
    end_at: string | null;
    job_counts: { accepted: number; running: number };
  }[];
  now: Date;
}) {
  const until = now.getTime() + 7 * 86_400_000;
  const within = (iso: string | null) => {
    const at = iso ? Date.parse(iso) : NaN;
    return Number.isFinite(at) && at >= now.getTime() && at < until;
  };
  const events = campaigns
    .flatMap((campaign) => [
      ...(within(campaign.start_at)
        ? [{ campaign, at: campaign.start_at!, kind: "Starts" as const }]
        : []),
      ...(within(campaign.end_at)
        ? [{ campaign, at: campaign.end_at!, kind: "Ends" as const }]
        : []),
    ])
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  if (!events.length) return <Empty>No campaigns start or end this week.</Empty>;
  const days = new Map<string, typeof events>();
  for (const event of events) {
    const key = dayKey.format(new Date(event.at));
    days.set(key, [...(days.get(key) ?? []), event]);
  }
  return (
    <>
      {[...days.values()].map((list) => (
        <div key={list[0]!.at} className="staff-day">
          <h3>{shortDay(list[0]!.at)}</h3>
          <ul className="staff-history">
            {list.map(({ campaign, kind }) => (
              // `.staff-history li` would shrink the gap to 2px: the badge kept clear of the name.
              <li key={`${campaign.id}-${kind}`} className="staff-week-row max-sm:gap-x-3!">
                <Chip tone={kind === "Starts" ? "green" : undefined}>{kind}</Chip>
                <Link href={`/admin/campaigns/${campaign.id}`} className="staff-link min-w-0">
                  {campaign.name}
                </Link>
                <span className="staff-num text-muted">
                  {/* Starting: the cars accepted for it; ending: the cars on running jobs. */}
                  {kind === "Starts"
                    ? `${plural(campaign.job_counts.accepted, "car", "cars")} accepted`
                    : `${plural(campaign.job_counts.running, "car", "cars")} running`}
                </span>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </>
  );
}
