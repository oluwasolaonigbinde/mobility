import type { Metadata } from "next";
import Link from "next/link";
import { Chip, type ChipTone } from "@/components/staff/chips";
import { DataTable, TableToolbar, type Column } from "@/components/staff/data-table";
import { Empty, Unavailable } from "@/components/staff/states";
import { Pagination } from "@/components/ui/pagination";
import { ViewTabs } from "@/components/ui/tabs";
import { adminValueFailure } from "@/lib/api/admin-read";
import { createApiClient } from "@/lib/api/client";
import type { components } from "@/lib/api/schema";
import { getSessionToken } from "@/lib/auth/session";
import { requireStaff } from "@/lib/staff/access";
import { adminStatus } from "@/lib/status/admin";
import { campaignDay, campaignDayProgress } from "@/lib/campaigns/day-progress";
import { readSourceCounts } from "@/lib/staff/counts";
import { companyLine, shortDay, waitingFor } from "@/lib/staff/format";
import { NONE } from "@/lib/staff/none";
import { readFirst } from "@/lib/staff/read-first";
import { sumSources } from "@/lib/staff/workspaces";

export const metadata: Metadata = { title: "Campaigns" };

type Campaign = components["schemas"]["AdminCampaignListItemRead"];
type Status = components["schemas"]["CampaignStatus"] | "finished";

const PAGE = 25;
const TABS = [
  { id: "active", label: "Active", status: "active" },
  { id: "decide", label: "To decide" },
  { id: "ready", label: "Approved", status: "approved" },
  { id: "paused", label: "Paused", status: "paused" },
  { id: "ended", label: "Ended", status: "finished" },
] as const;
/** Ended lists finished and cancelled campaigns together, newest first like each read. */
const ENDED: Status[] = ["finished", "cancelled"];

interface DecideRow {
  key: string;
  campaignId: string;
  name: string;
  company?: string;
  request: "Approval" | "Change" | "Cancellation";
  href: string;
  start?: string | null;
  end?: string | null;
  at: string;
}

const REQUEST_TONE: Record<DecideRow["request"], ChipTone | undefined> = {
  Approval: "gold",
  Change: undefined,
  Cancellation: "red",
};

function dates(start?: string | null, end?: string | null) {
  return start && end ? `${shortDay(start)} – ${shortDay(end)}` : NONE;
}

export default async function CampaignsPage({
  searchParams,
}: {
  searchParams: Promise<{ tab?: string; q?: string; offset?: string }>;
}) {
  const access = await requireStaff();
  const params = await searchParams;
  // To decide is Operations' work: a login that can decide neither campaigns nor changes
  // reads the lists without it.
  const decides = access.can("campaigns.review") || access.can("campaigns.operate");
  const tabs = TABS.filter((item) => decides || item.id !== "decide");
  const tab = tabs.find((item) => item.id === params.tab) ?? TABS[0];
  const offset = Math.max(0, Math.floor(Number(params.offset) || 0));
  const q = params.q?.trim().slice(0, 120) || undefined;
  const api = createApiClient(await getSessionToken());
  const href = (id: string, extra: Record<string, string> = {}) => {
    const query = new URLSearchParams(id === TABS[0].id ? extra : { tab: id, ...extra });
    return query.size ? `/admin/campaigns?${query}` : "/admin/campaigns";
  };
  const counts = await readSourceCounts();

  return (
    <>
      <header className="staff-head">
        <h1>Campaigns</h1>
      </header>
      <ViewTabs
        fit
        label="Campaigns"
        items={tabs.map((item) => ({
          href: href(item.id),
          label: item.label,
          active: item.id === tab.id,
          count:
            item.id === "decide"
              ? sumSources(counts, ["campaigns", "changes", "cancellation_requests"])
              : undefined,
        }))}
      />
      {tab.id === "decide" ? (
        <ToDecide
          api={api}
          offset={offset}
          hrefFor={(next) => href("decide", next ? { offset: String(next) } : {})}
        />
      ) : (
        <ByStatus
          api={api}
          tab={tab}
          q={q}
          offset={offset}
          clearHref={href(tab.id)}
          hrefFor={(next) =>
            href(tab.id, { ...(q ? { q } : {}), ...(next ? { offset: String(next) } : {}) })
          }
        />
      )}
    </>
  );
}

/** The campaign's road so far: "Day 31 of 91" over the stretch already driven. */
function Progress({ campaign, now }: { campaign: Campaign; now: Date }) {
  const day = campaignDay(campaign.start_at, campaign.end_at, campaign.status, now);
  if (!day) return NONE;
  const { elapsed, duration } = campaignDayProgress(campaign.start_at!, campaign.end_at!, now)!;
  return (
    <span className="staff-progress">
      <span className="staff-num">{day}</span>
      <span className="staff-progress-road" aria-hidden="true">
        <span style={{ width: `${(elapsed / duration) * 100}%` }} />
      </span>
    </span>
  );
}

async function ToDecide({
  api,
  offset,
  hrefFor,
}: {
  api: ReturnType<typeof createApiClient>;
  offset: number;
  hrefFor: (offset: number) => string;
}) {
  // Read enough of each list, oldest first, to page the merged list exactly.
  const [campaigns, changes, cancellations] = await Promise.all([
    readFirst(
      (limit, from) =>
        api
          .GET("/api/v1/admin/campaigns/pending-review", {
            params: { query: { limit, offset: from, oldest_first: true } },
          })
          .then(({ data }) => data)
          .catch(adminValueFailure),
      offset + PAGE,
    ),
    readFirst(
      (limit, from) =>
        api
          .GET("/api/v1/admin/campaign-change-requests/pending", {
            params: { query: { limit, offset: from, status: "pending_admin" } },
          })
          .then(({ data }) => data)
          .catch(adminValueFailure),
      offset + PAGE,
    ),
    readFirst(
      (limit, from) =>
        api
          .GET("/api/v1/admin/complaints", {
            params: {
              query: { queue: "with_operations", oldest_first: true, limit, offset: from },
            },
          })
          .then(({ data }) => data)
          .catch(adminValueFailure),
      offset + PAGE,
    ),
  ]);
  if (!campaigns || !changes || !cancellations) return <Unavailable retryHref={hrefFor(offset)} />;
  const rows: DecideRow[] = [
    ...campaigns.items.map((campaign) => ({
      key: `campaign:${campaign.id}`,
      campaignId: campaign.id,
      name: campaign.name,
      company: companyLine(campaign.name, campaign.organization?.name),
      request: "Approval" as const,
      href: `/admin/campaigns/${campaign.id}`,
      start: campaign.start_at,
      end: campaign.end_at,
      at: campaign.submitted_at ?? campaign.created_at,
    })),
    ...changes.items.map((change) => ({
      key: `change:${change.id}`,
      campaignId: change.campaign_id,
      name: change.campaign_name ?? "Campaign",
      request: "Change" as const,
      href: `/admin/campaigns/${change.campaign_id}?tab=changes`,
      start: change.campaign_start_at,
      end: change.campaign_end_at,
      at: change.created_at,
    })),
    ...cancellations.items.flatMap((request) =>
      request.campaign_id
        ? [
            {
              key: `cancellation:${request.id}`,
              campaignId: request.campaign_id,
              name: request.reference_label ?? "Campaign",
              company: companyLine(request.reference_label ?? "", request.party_name),
              request: "Cancellation" as const,
              href: `/admin/campaigns/${request.campaign_id}?request=${request.id}`,
              at: request.created_at,
            },
          ]
        : [],
    ),
  ].sort((a, b) => Date.parse(a.at) - Date.parse(b.at) || a.key.localeCompare(b.key));
  const total = campaigns.total + changes.total + cancellations.total;
  const now = new Date();
  return (
    <section className="staff-surface" aria-label="To decide">
      <DataTable
        caption="Campaigns to decide"
        rows={rows.slice(offset, offset + PAGE)}
        rowKey={(row) => row.key}
        stack="rows"
        empty={<Empty>Nothing to decide.</Empty>}
        columns={[
          {
            key: "campaign",
            header: "Campaign",
            cell: (row) => (
              <span className="grid">
                <Link href={row.href} className="staff-row-link font-medium">
                  {row.name}
                </Link>
                {row.company ? <span className="staff-sub">{row.company}</span> : null}
              </span>
            ),
          },
          {
            key: "request",
            header: "Request",
            cell: (row) => <Chip tone={REQUEST_TONE[row.request]}>{row.request}</Chip>,
          },
          {
            key: "dates",
            header: "Dates",
            cell: (row) => <span className="staff-num">{dates(row.start, row.end)}</span>,
          },
          {
            key: "waiting",
            header: "Waiting",
            cell: (row) => (
              <span className="staff-num">
                <span className="sm:hidden">Waiting </span>
                {waitingFor(row.at, now)}
              </span>
            ),
          },
        ]}
      />
      <div className="px-4 pb-4 sm:px-6">
        <Pagination total={total} limit={PAGE} offset={offset} hrefFor={hrefFor} />
      </div>
    </section>
  );
}

async function ByStatus({
  api,
  tab,
  q,
  offset,
  clearHref,
  hrefFor,
}: {
  api: ReturnType<typeof createApiClient>;
  clearHref: string;
  tab: Exclude<(typeof TABS)[number], { id: "decide" }>;
  q?: string;
  offset: number;
  hrefFor: (offset: number) => string;
}) {
  const read = (status: Status, limit: number, from: number) =>
    api
      .GET("/api/v1/admin/campaigns", { params: { query: { status, q, limit, offset: from } } })
      .then(({ data }) => data)
      .catch(adminValueFailure);
  const page =
    tab.id === "ended" ? await readEnded(read, offset) : await read(tab.status, PAGE, offset);
  const now = new Date();
  const columns: Column<Campaign>[] = [
    {
      key: "campaign",
      header: "Campaign",
      cell: (campaign) => {
        const company = companyLine(campaign.name, campaign.organization?.name);
        return (
          <span className="grid">
            <Link href={`/admin/campaigns/${campaign.id}`} className="staff-row-link font-medium">
              {campaign.name}
            </Link>
            {company ? <span className="staff-sub">{company}</span> : null}
          </span>
        );
      },
    },
    ...(tab.id === "active"
      ? [
          {
            key: "progress",
            header: "Progress",
            cell: (campaign: Campaign) => <Progress campaign={campaign} now={now} />,
          },
        ]
      : []),
    {
      key: "dates",
      header: "Dates",
      cell: (campaign) => (
        <span className="staff-num">{dates(campaign.start_at, campaign.end_at)}</span>
      ),
    },
    ...(tab.id === "ended"
      ? [
          {
            key: "status",
            header: "Status",
            cell: (campaign: Campaign) =>
              campaign.status === "cancelled" ? (
                <Chip tone="red">{adminStatus(campaign.status)}</Chip>
              ) : (
                <Chip>{adminStatus(campaign.status)}</Chip>
              ),
          },
        ]
      : [
          {
            key: "cars",
            // Cars on running jobs: the rule the record's "Cars on jobs" and the Overview use.
            header: "Cars on jobs",
            align: "end" as const,
            cell: (campaign: Campaign) => (
              <span className="staff-num">
                {campaign.job_counts.running}{" "}
                <span className="sm:hidden">
                  {campaign.job_counts.running === 1 ? "car on a job" : "cars on jobs"}
                </span>
              </span>
            ),
          },
        ]),
  ];
  return (
    <>
      <TableToolbar
        label="Search campaigns"
        q={q ?? ""}
        searchLabel="Campaign or company"
        hidden={tab.id === TABS[0].id ? {} : { tab: tab.id }}
        clearHref={q ? clearHref : undefined}
      />
      <section className="staff-surface" aria-label={tab.label}>
        {!page ? (
          <Unavailable retryHref={hrefFor(offset)} />
        ) : (
          <>
            <DataTable
              caption={`${tab.label} campaigns`}
              columns={columns}
              rows={page.items}
              rowKey={(campaign) => campaign.id}
              stack="rows"
              empty={<Empty>{q ? "No campaigns match." : "No campaigns here."}</Empty>}
            />
            <div className="px-4 pb-4 sm:px-6">
              <Pagination total={page.total} limit={PAGE} offset={offset} hrefFor={hrefFor} />
            </div>
          </>
        )}
      </section>
    </>
  );
}

/** Finished and cancelled together, in the server's own order (newest first), paged as one. */
async function readEnded(
  read: (
    status: Status,
    limit: number,
    from: number,
  ) => Promise<{ items: Campaign[]; total: number } | undefined>,
  offset: number,
) {
  const lists = await Promise.all(
    ENDED.map((status) => readFirst((limit, from) => read(status, limit, from), offset + PAGE)),
  );
  if (lists.some((list) => !list)) return undefined;
  const items = lists
    .flatMap((list) => list!.items)
    .sort(
      (a, b) => Date.parse(b.created_at) - Date.parse(a.created_at) || a.id.localeCompare(b.id),
    );
  return {
    items: items.slice(offset, offset + PAGE),
    total: lists.reduce((sum, list) => sum + list!.total, 0),
  };
}
