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
import { companyLine, shortDay } from "@/lib/staff/format";
import { NONE } from "@/lib/staff/none";
import { hrefWith, offsetOf, oneOf, searchOf } from "@/lib/staff/query";
import { readFirst } from "@/lib/staff/read-first";
import { sumSources } from "@/lib/staff/workspaces";

export const metadata: Metadata = { title: "Campaigns" };

type Campaign = components["schemas"]["AdminCampaignListItemRead"];
type Status = components["schemas"]["CampaignStatus"] | "finished";

const PAGE = 25;
/** The Status choices, in the order a campaign moves through them; each is shown in staff words. */
const STATUSES: Status[] = [
  "draft",
  "pending_review",
  "approved",
  "active",
  "paused",
  "finished",
  "cancelled",
  "rejected",
];
/** One more choice: the campaigns whose new design is paid in full and waits for printing. */
const TO_PRINT = "design_to_print";
type Choice = Status | typeof TO_PRINT;
const STATUS_TONE: Partial<Record<Status, ChipTone>> = {
  pending_review: "gold",
  active: "green",
  cancelled: "red",
  rejected: "red",
};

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
  searchParams: Promise<{ tab?: string; status?: string; q?: string; offset?: string }>;
}) {
  const access = await requireStaff();
  const params = await searchParams;
  // To decide is Operations' work: a login that can decide neither campaigns nor changes
  // reads the lists without it.
  const decides = access.can("campaigns.review") || access.can("campaigns.operate");
  const deciding = decides && params.tab === "decide";
  const status = oneOf([...STATUSES, TO_PRINT] as Choice[], params.status);
  const offset = offsetOf(params.offset);
  const q = searchOf(params.q);
  const api = createApiClient(await getSessionToken());
  const counts = await readSourceCounts();

  return (
    <>
      <header className="staff-head">
        <h1>Campaigns</h1>
      </header>
      <ViewTabs
        fit
        label="Campaigns"
        items={[
          { href: "/admin/campaigns", label: "Campaigns", active: !deciding },
          ...(decides
            ? [
                {
                  href: "/admin/campaigns?tab=decide",
                  label: "To decide",
                  active: deciding,
                  count: sumSources(counts, ["campaigns", "changes", "cancellation_requests"]),
                },
              ]
            : []),
        ]}
      />
      {deciding ? (
        <ToDecide
          api={api}
          offset={offset}
          hrefFor={(next) => hrefWith("/admin/campaigns", { tab: "decide", offset: next })}
        />
      ) : (
        <ByStatus
          api={api}
          status={status}
          q={q}
          offset={offset}
          hrefFor={(next) => hrefWith("/admin/campaigns", { status, q, offset: next })}
        />
      )}
    </>
  );
}

/** The campaign's road so far: "Day 31 of 91" over the stretch already driven. */
function Progress({ campaign, now }: { campaign: Campaign; now: Date }) {
  // Only a running campaign has a road to show; a finished or cancelled one gets the dash.
  const running = campaign.status === "active" || campaign.status === "paused";
  const day = running && campaignDay(campaign.start_at, campaign.end_at, campaign.status, now);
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
            header: "Type",
            cell: (row) => <Chip tone={REQUEST_TONE[row.request]}>{row.request}</Chip>,
          },
          {
            key: "dates",
            header: "Dates",
            cell: (row) => <span className="staff-num">{dates(row.start, row.end)}</span>,
          },
          {
            key: "received",
            header: "Received",
            cell: (row) => (
              <span className="staff-num">
                {/* A phone row has no column names: the day says what it is. */}
                <span className="sm:hidden">Received </span>
                {shortDay(row.at)}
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
  status,
  q,
  offset,
  hrefFor,
}: {
  api: ReturnType<typeof createApiClient>;
  status?: Choice;
  q?: string;
  offset: number;
  hrefFor: (offset: number) => string;
}) {
  const page = await api
    .GET("/api/v1/admin/campaigns", {
      params: {
        query: {
          ...(status === TO_PRINT ? { design_to_print: true } : { status }),
          q,
          limit: PAGE,
          offset,
        },
      },
    })
    .then(({ data }) => data)
    .catch(adminValueFailure);
  const now = new Date();
  const columns: Column<Campaign>[] = [
    {
      key: "campaign",
      header: "Campaign",
      cell: (campaign) => {
        const company = companyLine(campaign.name, campaign.organization?.name);
        return (
          <span className="grid">
            <Link
              href={`/admin/campaigns/${campaign.id}${status === TO_PRINT ? "?tab=artwork" : ""}`}
              className="staff-row-link font-medium"
            >
              {campaign.name}
            </Link>
            {company ? <span className="staff-sub">{company}</span> : null}
          </span>
        );
      },
    },
    {
      key: "dates",
      header: "Dates",
      cell: (campaign) =>
        campaign.start_at && campaign.end_at ? (
          <span className="staff-num">
            <span className="sm:hidden">Runs </span>
            {dates(campaign.start_at, campaign.end_at)}
          </span>
        ) : (
          NONE
        ),
    },
    {
      key: "status",
      header: "Status",
      phone: "amount",
      cell: (campaign) => (
        <Chip tone={STATUS_TONE[campaign.status]}>{adminStatus(campaign.status, "campaign")}</Chip>
      ),
    },
    {
      key: "progress",
      header: "Progress",
      cell: (campaign) => <Progress campaign={campaign} now={now} />,
    },
    {
      key: "cars",
      // Cars on running jobs: the rule the record's "Cars on jobs" and the Overview use.
      header: "Cars on jobs",
      align: "end",
      cell: (campaign) => (
        <span className="staff-num">
          {campaign.job_counts.running}{" "}
          <span className="sm:hidden">
            {campaign.job_counts.running === 1 ? "car on a job" : "cars on jobs"}
          </span>
        </span>
      ),
    },
  ];
  return (
    <>
      <TableToolbar
        label="Find campaigns"
        q={q ?? ""}
        searchLabel="Campaign or company"
        autoApply
        filters={[
          {
            name: "status",
            label: "Status",
            value: status ?? "",
            options: [
              { value: "", label: "All" },
              ...STATUSES.map((value) => ({ value, label: adminStatus(value, "campaign") })),
              { value: TO_PRINT, label: "New design to print" },
            ],
          },
        ]}
        clearHref={q || status ? "/admin/campaigns" : undefined}
      />
      <section className="staff-surface" aria-label="Campaigns">
        {!page ? (
          <Unavailable retryHref={hrefFor(offset)} />
        ) : (
          <>
            <DataTable
              caption={
                status === TO_PRINT
                  ? "Campaigns with a new design to print"
                  : status
                    ? `${adminStatus(status, "campaign")} campaigns`
                    : "Campaigns"
              }
              columns={columns}
              rows={page.items}
              rowKey={(campaign) => campaign.id}
              stack="rows"
              empty={<Empty>{q || status ? "No campaigns match." : "No campaigns yet."}</Empty>}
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
