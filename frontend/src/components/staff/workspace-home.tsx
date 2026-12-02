import Link from "next/link";
import { PortalIcon, type PortalIconName } from "@/components/brand/portal-icon";
import { Pagination } from "@/components/ui/pagination";
import { FilterChips } from "@/components/ui/tabs";
import { ResolveAlertForm } from "@/app/admin/payouts/automatic/controls";
import { readOldestAcross, readQueueSource, type QueueTask } from "@/app/admin/work-queue";
import { adminValueFailure } from "@/lib/api/admin-read";
import { createApiClient } from "@/lib/api/client";
import { readAdminBadgeSummary } from "@/lib/api/navigation";
import { getSessionToken } from "@/lib/auth/session";
import { requireStaff } from "@/lib/staff/access";
import { waitingFor } from "@/lib/staff/format";
import { WORK_SOURCES, sumSources, workspaceById, type WorkspaceId } from "@/lib/staff/workspaces";
import { BelongsTo, Empty, Unavailable } from "./states";

const PAGE = 25;

const ICONS: Record<string, { icon: PortalIconName; tone?: "red" }> = {
  campaigns: { icon: "megaphone" },
  changes: { icon: "document" },
  paused: { icon: "megaphone" },
  budget_paused: { icon: "megaphone" },
  bank_checks: { icon: "wallet" },
  tracking_alerts: { icon: "alert", tone: "red" },
  applications: { icon: "people" },
  cars: { icon: "car" },
  artwork: { icon: "megaphone" },
  photos: { icon: "car" },
  trips: { icon: "flag", tone: "red" },
  payment_alerts: { icon: "alert", tone: "red" },
  batches: { icon: "wallet" },
  quotes: { icon: "bill" },
  corrections: { icon: "document" },
  complaints: { icon: "chat" },
  disputes: { icon: "flag" },
  contacts: { icon: "user" },
  enquiries: { icon: "mail" },
};

type Row = QueueTask & { source: string; name: string; reason: string; href: string };

async function describe(source: string, tasks: QueueTask[]): Promise<Row[]> {
  return Promise.all(tasks.map(async (task) => ({ ...task, ...(await task.describe()), source })));
}

/** A workspace's stage 1 home: its waiting work, one list per source, oldest first. */
export async function WorkspaceHome({
  id,
  searchParams,
}: {
  id: WorkspaceId;
  searchParams: Promise<{ source?: string; offset?: string }>;
}) {
  const access = await requireStaff();
  const workspace = workspaceById(id);
  if (!access.workspaces.some((allowed) => allowed.id === id)) {
    const home = access.workspaces[0];
    return (
      <BelongsTo
        departments={[workspace.owner]}
        home={home ? { href: home.home, label: home.label } : undefined}
      />
    );
  }
  const params = await searchParams;
  const sources = workspace.sources.map((source) => WORK_SOURCES[source]!).filter(Boolean);
  const listed = sources.filter((source) => source.listed);
  const selected = listed.find((source) => source.id === params.source);
  const offset = Math.max(0, Math.floor(Number(params.offset) || 0));
  const base = workspace.home;

  const [badges, all, one] = await Promise.all([
    getSessionToken()
      .then((token) => readAdminBadgeSummary(createApiClient(token)))
      .then(({ data }) => data?.source_counts)
      .catch(adminValueFailure),
    readOldestAcross(
      listed.map((source) => source.id),
      PAGE,
    ),
    selected ? readQueueSource(selected.id, PAGE, offset) : undefined,
  ]);

  // The same server counts as the rail's Waiting, so the two always agree.
  const total = (sourceId: string) =>
    badges?.[sourceId] ?? all.find((read) => read.id === sourceId)?.read?.total;
  const failed = all.filter((read) => !read.read).map((read) => WORK_SOURCES[read.id]!.label);
  const allTotal = sumSources(badges, workspace.sources);
  const shown = sources.filter((source) => source.id === selected?.id || total(source.id) !== 0);

  let rows: Row[] | undefined;
  let rowsTotal = 0;
  try {
    if (selected) {
      if (one) {
        rows = await describe(selected.id, one.items);
        rowsTotal = one.total;
      }
    } else {
      rows = (
        await Promise.all(all.map((read) => (read.read ? describe(read.id, read.read.items) : [])))
      )
        .flat()
        .sort((a, b) => Date.parse(a.at) - Date.parse(b.at) || a.key.localeCompare(b.key))
        .slice(0, PAGE);
      rowsTotal = rows.length;
    }
  } catch (error) {
    rows = adminValueFailure(error);
  }

  const now = new Date();
  const hrefFor = (sourceId?: string, nextOffset = 0) => {
    const query = new URLSearchParams();
    if (sourceId) query.set("source", sourceId);
    if (nextOffset) query.set("offset", String(nextOffset));
    return query.size ? `${base}?${query}` : base;
  };

  return (
    <>
      <div className="staff-skyline" aria-hidden="true" />
      <header className="staff-head">
        <h1>{workspace.label}</h1>
      </header>
      <FilterChips
        label="Work lists"
        items={[
          { href: base, label: "All", active: !selected, count: allTotal },
          ...shown.map((source) => ({
            href: source.listed ? hrefFor(source.id) : source.href,
            label: source.listed ? (
              source.label
            ) : (
              <>
                {source.label}
                <PortalIcon name="arrow" className="size-3.5" />
              </>
            ),
            active: selected?.id === source.id,
            count: total(source.id),
          })),
        ]}
      />
      <section className="staff-surface" aria-label={selected?.label ?? "All waiting work"}>
        {failed.length && !selected ? (
          <Unavailable retryHref={base}>Couldn&apos;t load {failed.join(", ")}</Unavailable>
        ) : null}
        {!rows ? (
          <Unavailable retryHref={hrefFor(selected?.id, offset)} />
        ) : !rows.length ? (
          <Empty>Nothing waiting.</Empty>
        ) : (
          <ul className="staff-list">
            {rows.map((row) => {
              const look = ICONS[row.source] ?? { icon: "inbox" as const };
              const body = (
                <>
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
                </>
              );
              return (
                <li key={row.key}>
                  {row.alertId ? (
                    <>
                      <div className="staff-row">{body}</div>
                      <details className="staff-row-more">
                        <summary className="staff-link">Resolve</summary>
                        <div className="mt-3 max-w-md">
                          <ResolveAlertForm alertId={row.alertId} />
                        </div>
                      </details>
                    </>
                  ) : (
                    <Link href={row.href} className="staff-row">
                      {body}
                    </Link>
                  )}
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
              hrefFor={(next) => hrefFor(selected.id, next)}
            />
          </div>
        ) : null}
      </section>
    </>
  );
}
