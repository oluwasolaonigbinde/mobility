import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { PortalIcon, type PortalIconName } from "@/components/brand/portal-icon";
import { DataTable } from "@/components/staff/data-table";
import { FiguresBand } from "@/components/staff/figures-band";
import { RouteLine } from "@/components/staff/route-line";
import { Empty, Unavailable } from "@/components/staff/states";
import { requireStaff } from "@/lib/staff/access";
import { countFigure, moneyFigure, plural, shortDay, waitingFor } from "@/lib/staff/format";
import { readOverviewSummary, type OverviewSummary } from "@/lib/staff/overview";
import {
  DEPARTMENT_LABELS,
  WORK_SOURCES,
  workspaceById,
  type Department,
  type WorkspaceId,
} from "@/lib/staff/workspaces";

export const metadata: Metadata = { title: "Overview" };

const DEPARTMENT_ROWS: { department: Department; workspace: WorkspaceId }[] = [
  { department: "operations", workspace: "operations" },
  { department: "compliance", workspace: "compliance" },
  { department: "finance", workspace: "finance" },
  { department: "customer_service", workspace: "customer_service" },
];

const ATTENTION: Record<
  string,
  {
    text: (count: number) => string;
    owner: Department;
    icon: PortalIconName;
    tone?: "red";
    href?: string;
  }
> = {
  suspicious_trips_past_review: {
    text: (n) => `${plural(n, "suspicious trip", "suspicious trips")} past the 7-day review`,
    owner: "compliance",
    icon: "flag",
    tone: "red",
  },
  failed_driver_payments: {
    text: (n) => plural(n, "failed payment", "failed payments"),
    owner: "finance",
    icon: "alert",
    tone: "red",
    href: "/admin/finance/payouts?tab=problems",
  },
  expired_car_approvals: {
    text: (n) => `${plural(n, "car approval", "car approvals")} expired on an active job`,
    owner: "compliance",
    icon: "document",
    href: "/admin/cars?tab=expired",
  },
  inactive_cars: {
    text: (n) => `${plural(n, "car", "cars")} inactive for 7 days`,
    owner: "operations",
    icon: "car",
    href: "/admin/cars?tab=inactive",
  },
  system_health_alerts: {
    text: (n) => plural(n, "system health alert", "system health alerts"),
    owner: "super_admin",
    icon: "sliders",
    href: "/admin/administration/system",
  },
};

export default async function OverviewPage() {
  const access = await requireStaff();
  if (!access.can("overview.read")) {
    const home = access.workspaces.find((workspace) => workspace.id !== "overview");
    if (home) redirect(home.home);
  }
  const summary = await readOverviewSummary();
  return (
    <>
      <div className="staff-skyline" aria-hidden="true" />
      <header className="staff-head">
        <h1>Overview</h1>
      </header>
      {summary ? <Summary summary={summary} /> : <Unavailable retryHref="/admin" />}
    </>
  );
}

function Summary({ summary }: { summary: OverviewSummary }) {
  const { figures, currency } = summary;
  const money = (value: string | null) => moneyFigure(value, currency);
  const carsOnJobs = countFigure(figures.cars_on_jobs);
  const onHold = money(figures.owed_to_drivers_on_hold);
  const now = new Date();
  const { campaigns, drivers } = summary.pipelines;
  return (
    <>
      <FiguresBand
        label="This month and today"
        figures={[
          { label: "Active campaigns", value: countFigure(figures.active_campaigns) },
          {
            label: "Cars that drove today",
            value: countFigure(figures.cars_drove_today),
            note: carsOnJobs === undefined ? undefined : `of ${carsOnJobs} on jobs`,
          },
          { label: "Received this month", value: money(figures.received_this_month) },
          {
            label: "Paid to drivers this month",
            value: money(figures.paid_to_drivers_this_month),
          },
          { label: "Owed by advertisers", value: money(figures.owed_by_advertisers) },
          {
            label: "Owed to drivers",
            value: money(figures.owed_to_drivers),
            note:
              onHold && Number(figures.owed_to_drivers_on_hold) > 0
                ? `${onHold} on hold`
                : undefined,
          },
        ]}
      />

      <div className="staff-grid-wide staff-section">
        <section className="staff-surface" aria-labelledby="departments-title">
          <div className="staff-panel-head">
            <h2 id="departments-title">Departments</h2>
          </div>
          <DataTable
            caption="Waiting work by department"
            stack="compact"
            rowKey={(row) => row.department}
            rows={DEPARTMENT_ROWS.map((row) => departmentRow(summary, row, now))}
            empty={null}
            columns={[
              {
                key: "department",
                header: "Department",
                cell: (row) => (
                  <>
                    <Link href={row.home} className="staff-row-link">
                      {row.label}
                    </Link>
                    {row.sources.length ? (
                      <ul className="mt-1.5 flex flex-wrap gap-x-4 gap-y-1 max-sm:gap-2">
                        {row.sources.map((source) => (
                          <li key={source.id}>
                            {/* On a phone each count and its label are one tappable box. */}
                            <Link
                              href={source.href}
                              className="text-muted hover:text-amber-soft max-sm:border-edge max-sm:bg-raised text-[0.8125rem] underline-offset-[3px] hover:underline max-sm:inline-flex max-sm:min-h-9 max-sm:items-center max-sm:gap-1.5 max-sm:rounded-md max-sm:border max-sm:px-2.5"
                            >
                              {source.label}{" "}
                              <span className="text-ink font-semibold tabular-nums">
                                {source.count}
                              </span>
                            </Link>
                          </li>
                        ))}
                      </ul>
                    ) : null}
                  </>
                ),
              },
              {
                key: "waiting",
                header: "Waiting",
                align: "end",
                cell: (row) =>
                  row.waiting === undefined ? (
                    <span className="text-muted">Unavailable</span>
                  ) : (
                    <span className="font-display text-lg font-semibold tabular-nums">
                      {row.waiting}
                      <span className="font-sans text-sm font-normal sm:hidden"> waiting</span>
                    </span>
                  ),
              },
              {
                key: "oldest",
                header: "Oldest",
                cell: (row) =>
                  row.oldest ? (
                    <span className="text-muted whitespace-nowrap">
                      <span className="sm:hidden">oldest </span>
                      {row.oldest}
                    </span>
                  ) : null,
              },
            ]}
          />
        </section>

        <section className="staff-surface" aria-labelledby="attention-title">
          <div className="staff-panel-head">
            <h2 id="attention-title">Needs attention</h2>
          </div>
          <AttentionList attention={summary.attention} />
        </section>
      </div>

      {/* Not on a phone: there it would be a third block of the same counts after
          Departments and Needs attention; the Campaigns and Drivers tabs list each stage. */}
      <section className="staff-section max-sm:hidden" aria-labelledby="pipelines-title">
        <div className="staff-section-head">
          <h2 id="pipelines-title">Pipelines</h2>
        </div>
        <div className="staff-surface">
          <div className="staff-pipeline">
            <h3>Campaigns</h3>
            <RouteLine
              label="Campaigns by stage"
              stops={[
                {
                  name: "In review",
                  count: pipelineCount(campaigns?.in_review),
                },
                {
                  name: "Approved",
                  count: pipelineCount(campaigns?.approved),
                  href: "/admin/campaigns?tab=ready",
                },
                {
                  name: "Active",
                  count: pipelineCount(campaigns?.active),
                  href: "/admin/campaigns?tab=active",
                },
                {
                  name: "Paused",
                  count: pipelineCount(campaigns?.paused),
                  href: "/admin/campaigns?tab=paused",
                },
                { name: "Ended", count: pipelineCount(campaigns?.ended) },
              ]}
            />
          </div>
          <div className="staff-pipeline">
            <h3>Drivers</h3>
            <RouteLine
              label="Drivers by stage"
              stops={[
                {
                  name: "Applied",
                  count: pipelineCount(drivers?.applied),
                  href: "/admin/drivers",
                },
                {
                  name: "Approved",
                  count: pipelineCount(drivers?.approved),
                  href: "/admin/drivers?tab=approved",
                },
                {
                  name: "Available",
                  count: pipelineCount(drivers?.available),
                  href: "/admin/drivers?tab=available",
                },
                {
                  name: "On a job",
                  count: pipelineCount(drivers?.on_a_job),
                  href: "/admin/drivers?tab=on_a_job",
                },
              ]}
            />
          </div>
        </div>
      </section>
    </>
  );
}

function pipelineCount(value: number | null | undefined): number | null {
  return countFigure(value) ?? null;
}

function departmentRow(
  summary: OverviewSummary,
  { department, workspace }: (typeof DEPARTMENT_ROWS)[number],
  now: Date,
) {
  const own = summary.sources.filter((source) => source.department === department);
  const counts = own.map((source) => countFigure(source.count));
  const waiting = counts.some((count) => count === undefined)
    ? undefined
    : counts.reduce<number>((total, count) => total + (count ?? 0), 0);
  const oldest = own
    .filter((source) => (countFigure(source.count) ?? 0) > 0 && source.oldest_at)
    .map((source) => source.oldest_at!)
    .sort((a, b) => Date.parse(a) - Date.parse(b))[0];
  return {
    department,
    label: DEPARTMENT_LABELS[department],
    home: workspaceById(workspace).home,
    waiting,
    oldest: waiting ? waitingFor(oldest, now) : undefined,
    sources: own
      .filter((source) => (countFigure(source.count) ?? 0) > 0)
      .map((source) => ({
        id: source.id,
        count: source.count!,
        label: WORK_SOURCES[source.id]?.label ?? "Other work",
        href: WORK_SOURCES[source.id]?.href ?? workspaceById(workspace).home,
      })),
  };
}

function AttentionList({ attention }: { attention: OverviewSummary["attention"] }) {
  const rows = attention.filter(
    (item) => ATTENTION[item.kind] && (countFigure(item.count) ?? 0) > 0,
  );
  if (!rows.length) return <Empty>Nothing needs attention.</Empty>;
  return (
    <ul className="staff-list">
      {rows.map((item) => {
        const kind = ATTENTION[item.kind]!;
        const since = shortDay(item.since);
        const body = (
          <>
            <span className="staff-row-icon" data-tone={kind.tone ?? "quiet"} aria-hidden="true">
              <PortalIcon name={kind.icon} />
            </span>
            <span className="staff-row-title">{kind.text(item.count)}</span>
            <span className="staff-row-detail">
              {/* Where it is handled: the Administration workspace, not the role's name. */}
              {kind.owner === "super_admin" ? "Administration" : DEPARTMENT_LABELS[kind.owner]}
              {since ? ` · since ${since}` : ""}
            </span>
          </>
        );
        return (
          <li key={item.kind}>
            {kind.href ? (
              <Link href={kind.href} className="staff-row" data-go="">
                {body}
              </Link>
            ) : (
              <div className="staff-row">{body}</div>
            )}
          </li>
        );
      })}
    </ul>
  );
}
