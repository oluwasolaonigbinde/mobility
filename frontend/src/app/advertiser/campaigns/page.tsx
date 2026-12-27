import type { Metadata } from "next";
import Link from "next/link";
import { createApiClient } from "@/lib/api/client";
import { requireRole } from "@/lib/auth/current-user";
import { getSessionToken } from "@/lib/auth/session";
import { formatDateRange } from "@/lib/format";
import { isCampaignStatus, statusLabel, statusTone } from "@/lib/campaigns/status";
import { PageHeader } from "@/components/ui/page-header";
import { Panel } from "@/components/ui/panel";
import { StatusChip } from "@/components/ui/status-chip";
import { EmptyState } from "@/components/ui/empty-state";
import { Pagination } from "@/components/ui/pagination";
import { FilterChips } from "@/components/ui/tabs";
import { DataUnavailable } from "@/components/ui/data-unavailable";
import { loadAllAdvertiserPages } from "@/lib/advertiser/page-data";
import { BudgetRemaining } from "@/components/campaigns/budget-remaining";
import { campaignDay } from "@/lib/campaigns/day-progress";
import { CampaignTimeline } from "@/components/campaigns/campaign-timeline";
import { buttonClass } from "@/components/ui/button";
import { cx } from "@/lib/cx";

export const metadata: Metadata = { title: "Campaigns" };

const PAGE_SIZE = 20;

interface SearchParams {
  group?: string;
  offset?: string;
}

const groups = {
  // Paused campaigns are not running (the dashboard counts only running ones), so say so.
  running: {
    label: "Running or paused",
    statuses: ["active", "paused"],
    empty: "No campaigns running or paused.",
  },
  setup: {
    label: "Being set up",
    statuses: ["draft", "pending_review", "approved", "rejected"],
    empty: "No campaigns being set up.",
  },
  finished: {
    label: "Finished",
    statuses: ["finished", "cancelled"],
    empty: "No campaigns finished.",
  },
} as const;
type Group = keyof typeof groups;
const GROUPS = Object.keys(groups) as Group[];

function listHref(group: Group, offset = 0): string {
  return `/advertiser/campaigns?group=${group}${offset ? `&offset=${offset}` : ""}`;
}

export default async function CampaignsPage({
  searchParams,
}: {
  searchParams: Promise<SearchParams>;
}) {
  const params = await searchParams;
  await requireRole("advertiser");
  const api = createApiClient(await getSessionToken());
  const loaded = await loadAllAdvertiserPages((next) =>
    api.GET("/api/v1/advertiser/campaigns", { params: { query: { limit: 100, offset: next } } }),
  );
  const campaigns =
    loaded.available && loaded.data.every((campaign) => isCampaignStatus(campaign.status))
      ? loaded.data
      : null;
  const inGroup = (group: Group) =>
    (campaigns ?? []).filter((campaign) =>
      (groups[group].statuses as readonly string[]).includes(campaign.status),
    );
  // Without a choice in the address, the first group that has campaigns.
  const group =
    GROUPS.find((key) => key === params.group) ??
    GROUPS.find((key) => inGroup(key).length) ??
    "running";
  const filtered = inGroup(group);
  const total = filtered.length;
  const lastPage = Math.max(0, Math.ceil(total / PAGE_SIZE) - 1);
  const page = Math.min(lastPage, Math.floor(Math.max(0, Number(params.offset) || 0) / PAGE_SIZE));
  const items = filtered.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);
  // Running is the normal state of the running tab, so only a pause shows there.
  const hasChip = (status: string) => group !== "running" || status === "paused";
  const showStatus = items.some((campaign) => hasChip(campaign.status));
  const cell = "sm:table-cell sm:px-5 sm:py-4";

  return (
    <div className="animate-rise mx-auto max-w-6xl">
      <PageHeader
        title="Campaigns"
        actions={
          <Link href="/advertiser/campaigns/new" className={buttonClass()}>
            New campaign
          </Link>
        }
      />
      {campaigns?.length === 0 ? null : (
        <FilterChips
          label="Campaign groups"
          items={GROUPS.map((key) => ({
            href: listHref(key),
            label: groups[key].label,
            active: key === group,
            count: campaigns ? inGroup(key).length : undefined,
          }))}
        />
      )}
      {!campaigns ? (
        <DataUnavailable
          what="Your campaigns"
          reason={loaded.available ? "protocol" : loaded.reason}
          retryHref={listHref(group, page * PAGE_SIZE)}
        />
      ) : items.length === 0 ? (
        <EmptyState title={campaigns.length ? groups[group].empty : "No campaigns yet."} />
      ) : (
        <>
          <Panel className="overflow-hidden">
            <div className="overflow-x-auto">
              <table className="block w-full text-[15px] sm:table sm:min-w-[640px]">
                <thead className="sr-only sm:not-sr-only sm:table-header-group">
                  <tr className="border-edge micro text-muted border-b text-left">
                    <th className="px-5 py-3.5 font-normal">Campaign</th>
                    {showStatus ? <th className="px-5 py-3.5 font-normal">Status</th> : null}
                    <th className="px-5 py-3.5 font-normal">Dates</th>
                    <th className="px-5 py-3.5 text-right font-normal">Budget</th>
                  </tr>
                </thead>
                <tbody className="block sm:table-row-group">
                  {items.map((c) => (
                    <tr
                      key={c.id}
                      className="border-edge/60 hover:bg-raised/50 grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-4 gap-y-2 border-b px-5 py-4 transition-colors last:border-0 sm:table-row"
                    >
                      <td className={cx(cell, !hasChip(c.status) && "col-span-2")}>
                        <Link
                          href={`/advertiser/campaigns/${c.id}`}
                          data-row-link
                          className="hover:text-amber font-medium"
                        >
                          {c.name}
                        </Link>
                      </td>
                      {showStatus ? (
                        <td
                          className={cx(
                            cell,
                            "text-right sm:text-left",
                            !hasChip(c.status) && "hidden",
                          )}
                        >
                          {hasChip(c.status) ? (
                            <StatusChip tone={statusTone[c.status]}>
                              {statusLabel[c.status]}
                            </StatusChip>
                          ) : null}
                        </td>
                      ) : null}
                      <td className={cx(cell, "text-muted text-balance")}>
                        {formatDateRange(c.start_at, c.end_at)}
                        <p className="text-green text-sm">
                          {campaignDay(c.start_at, c.end_at, c.status)}
                        </p>
                      </td>
                      <td className={cx(cell, "text-right tabular-nums")}>
                        {group === "setup" ? (
                          <p className="text-muted text-sm sm:hidden">Budget</p>
                        ) : null}
                        <BudgetRemaining campaign={c} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Panel>
          <Pagination
            total={total}
            limit={PAGE_SIZE}
            offset={page * PAGE_SIZE}
            hrefFor={(offset) => listHref(group, offset)}
          />
        </>
      )}
      <CampaignTimeline campaigns={campaigns ?? []} />
    </div>
  );
}
