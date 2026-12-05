import type { Metadata } from "next";
import Link from "next/link";
import { PortalIcon, type PortalIconName } from "@/components/brand/portal-icon";
import { Chip } from "@/components/staff/chips";
import { FiguresBand } from "@/components/staff/figures-band";
import { Empty, Unavailable } from "@/components/staff/states";
import { workspaceAccess } from "@/components/staff/workspace-access";
import { Pagination } from "@/components/ui/pagination";
import { FilterChips } from "@/components/ui/tabs";
import { adminValueFailure } from "@/lib/api/admin-read";
import { createApiClient } from "@/lib/api/client";
import { getSessionToken } from "@/lib/auth/session";
import { readSourceCounts, sourceCount } from "@/lib/staff/counts";
import { countFigure, plural, shortDay, waitingFor } from "@/lib/staff/format";
import { sumSources, WORK_SOURCES } from "@/lib/staff/workspaces";
import { readOldestAcross, readQueueSource, type QueueTask } from "../work-queue";

export const metadata: Metadata = { title: "Today" };

const PAGE = 25;
const SOURCES = [
  "campaigns",
  "changes",
  "cancellation_requests",
  "jobs_to_start",
  "tracking_alerts",
] as const;
const ICONS: Record<string, { icon: PortalIconName; tone?: "red" }> = {
  campaigns: { icon: "megaphone" },
  changes: { icon: "document" },
  cancellation_requests: { icon: "close", tone: "red" },
  jobs_to_start: { icon: "car" },
  tracking_alerts: { icon: "alert", tone: "red" },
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

export default async function TodayPage({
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
  // Not in the list or its counts: each opens its own tab on Cars.
  const carsToCheck = [
    { href: "/admin/cars?tab=inactive", label: "Inactive 7 days", count: inactive },
    { href: "/admin/cars?tab=expired", label: "Approval expired", count: expired },
  ].filter((item): item is typeof item & { count: number } => Boolean(item.count));
  const now = new Date();
  const href = (source?: string, next = 0) => {
    const query = new URLSearchParams();
    if (source) query.set("source", source);
    if (next) query.set("offset", String(next));
    return query.size ? `/admin/operations?${query}` : "/admin/operations";
  };

  const fig = (value: number | null | undefined, link?: string) => {
    const count = countFigure(value);
    if (count === undefined) return undefined;
    return link && count > 0 ? (
      <Link href={link}>
        {count}
        <PortalIcon name="arrow" />
      </Link>
    ) : (
      count
    );
  };

  return (
    <>
      <div className="staff-skyline" aria-hidden="true" />
      <header className="staff-head">
        <h1>Today</h1>
      </header>
      <FiguresBand
        label="Fleet today"
        figures={[
          {
            label: "Active campaigns",
            value: fig(summary?.active_campaigns, "/admin/campaigns?tab=active"),
          },
          {
            label: "Cars that drove today",
            value: fig(summary?.cars_drove_today),
            note:
              countFigure(summary?.cars_on_jobs) !== undefined
                ? `of ${summary!.cars_on_jobs} on jobs`
                : undefined,
          },
          {
            label: "Drivers available",
            value: fig(summary?.drivers_available, "/admin/drivers?tab=available"),
          },
          { label: "Offers waiting", value: fig(summary?.offers_waiting) },
        ]}
      />
      <div className="staff-cols mt-8">
        <section aria-labelledby="needs-you">
          <h2 id="needs-you" className="staff-section-title">
            Needs you
          </h2>
          <FilterChips
            label="Needs you"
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
            ) : !rows.length ? (
              <Empty>Nothing needs you.</Empty>
            ) : (
              <ul className="staff-list">
                {rows.map((row) => {
                  const look = ICONS[row.source] ?? { icon: "inbox" as const };
                  return (
                    <li key={row.key}>
                      <Link href={row.href} className="staff-row">
                        <span className="staff-row-icon" data-tone={look.tone} aria-hidden="true">
                          <PortalIcon name={look.icon} />
                        </span>
                        <span className="staff-row-title">{row.name}</span>
                        <span className="staff-row-detail">{row.reason}</span>
                        <span className="staff-row-wait">
                          <PortalIcon name="clock" />
                          <span className="sr-only">{row.event} </span>
                          {waitingFor(row.at, now)}
                        </span>
                      </Link>
                    </li>
                  );
                })}
              </ul>
            )}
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
            <section aria-labelledby="cars-to-check">
              <h2 id="cars-to-check" className="staff-section-title">
                Cars to check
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
    job_counts: { active: number };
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
                  {plural(campaign.job_counts.active, "car", "cars")}
                </span>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </>
  );
}
