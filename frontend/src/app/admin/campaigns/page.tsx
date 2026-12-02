import { adminReadFailure } from "@/lib/api/admin-read";
export const metadata = { title: "Campaigns" };
import Link from "next/link";
import { campaignDay } from "@/lib/campaigns/day-progress";
import { createApiClient } from "@/lib/api/client";
import { getSessionToken } from "@/lib/auth/session";
import { adminStatus, campaignSpendLabel } from "@/lib/status/admin";
import { formatDateRange, formatMoneyExact } from "@/lib/format";
import { PageHeader } from "@/components/ui/page-header";
import { Pagination } from "@/components/ui/pagination";
import { ViewTabs, FilterChips } from "@/components/ui/tabs";
import { QueueSearch, QueueUnavailable } from "../queue-search";
import type { components } from "@/lib/api/schema";
import { readAdminCampaigns } from "@/lib/api/navigation";

type Campaign = components["schemas"]["AdminCampaignRead"];
const tabs = [
  {
    id: "needs-review",
    title: "For review",
    statuses: ["pending_review"],
    sources: [
      { id: "pending_review", title: "Campaign details" },
      { id: "artwork", title: "Artwork" },
      { id: "installation", title: "Installation photos" },
      { id: "changes", title: "Change requests" },
    ],
  },
  {
    id: "getting-ready",
    title: "Getting ready",
    statuses: ["draft", "approved"],
    sources: [
      { id: "draft", title: "Draft" },
      { id: "approved", title: "Approved" },
    ],
  },
  {
    id: "live",
    title: "Active",
    statuses: ["active", "paused"],
    sources: [
      { id: "active", title: "Active" },
      { id: "paused", title: "Paused" },
    ],
  },
  {
    id: "ended",
    title: "Ended",
    statuses: ["finished", "cancelled", "rejected"],
    sources: [
      { id: "finished", title: "Completed" },
      { id: "cancelled", title: "Cancelled" },
      { id: "rejected", title: "Not approved" },
    ],
  },
];
export default async function CampaignsPage({
  searchParams,
}: {
  searchParams: Promise<{
    tab?: string;
    source?: string;
    q?: string;
    offset?: string;
    section?: string;
    [key: string]: string | undefined;
  }>;
}) {
  const p = await searchParams;
  const tab = tabs.find((t) => t.id === p.tab) ?? tabs[0]!;
  if (tab.sources.some((s) => s.id === p.source)) return CampaignList({ searchParams });
  const lists = await Promise.all(
    tab.sources.map(async (source) => ({
      source,
      body: await CampaignList(
        {
          searchParams: Promise.resolve({
            ...p,
            source: source.id,
            offset: p[source.id + "_offset"],
          }),
        },
        true,
      ),
    })),
  );
  return (
    <div className="mx-auto max-w-6xl">
      <PageHeader title="Campaigns" />
      <ViewTabs
        label="Campaign status"
        items={tabs.map((t) => ({
          href: `/admin/campaigns?tab=${t.id}`,
          label: t.title,
          active: t.id === tab.id,
        }))}
      />
      <div className="space-y-8">
        {lists.map(({ source, body }) => (
          <section key={source.id} aria-label={source.title}>
            <h2 className="mb-3 text-lg font-medium">{source.title}</h2>
            {body}
          </section>
        ))}
      </div>
    </div>
  );
}
async function CampaignList(
  { searchParams }: { searchParams: Promise<Record<string, string | undefined>> },
  embedded = false,
) {
  const p = await searchParams;
  const tab = tabs.find((t) => t.id === p.tab) ?? tabs[0]!;
  const source = tab.sources.find((s) => s.id === p.source) ?? tab.sources[0]!;
  const offset = Number.isFinite(Number(p.offset)) ? Math.max(0, Math.floor(Number(p.offset))) : 0;
  const api = createApiClient(await getSessionToken());
  let items:
    | {
        key: string;
        campaign: Campaign;
        next: string;
        section: string;
        job?: string;
        jobCount?: number;
      }[]
    | undefined;
  let total: number | undefined;
  if (source.id === "artwork") {
    const { data } = await api
      .GET("/api/v1/admin/creatives/pending-review", { params: { query: { limit: 25, offset } } })
      .catch(adminReadFailure);
    total = data?.total;
    if (data) {
      const parents = await Promise.all(
        data.items.map((row) =>
          api
            .GET("/api/v1/admin/campaigns/{campaign_id}", {
              params: { path: { campaign_id: row.creative.campaign_id } },
            })
            .catch(adminReadFailure),
        ),
      );
      if (parents.every((parent) => parent.data))
        items = data.items.map((row, i) => ({
          key: row.creative.id,
          campaign: parents[i]!.data!,
          next: `Review artwork: ${row.creative.name}`,
          section: "artwork",
        }));
    }
  } else if (source.id === "installation") {
    const { data } = await api
      .GET("/api/v1/admin/installation-evidence/pending")
      .catch(adminReadFailure);
    if (data) {
      total = data.items.length;
      const selected = data.items.slice(offset, offset + 25);
      const parents = await Promise.all(
        selected.map(async (evidence) => {
          const job = (
            await api
              .GET("/api/v1/admin/campaign-assignments/{assignment_id}", {
                params: { path: { assignment_id: evidence.assignment_id } },
              })
              .catch(adminReadFailure)
          ).data;
          if (!job || job.vehicle_id !== evidence.vehicle_id) return undefined;
          const campaign = (
            await api
              .GET("/api/v1/admin/campaigns/{campaign_id}", {
                params: { path: { campaign_id: job.campaign_id } },
              })
              .catch(adminReadFailure)
          ).data;
          return campaign
            ? {
                key: evidence.id,
                campaign,
                next: `Review installation photos: ${job.driver_profile?.full_name ?? "Driver"} · ${job.vehicle?.plate_number ?? "No car recorded"}`,
                section: "drivers",
                job: job.id,
              }
            : undefined;
        }),
      );
      if (parents.every((parent) => parent !== undefined)) items = parents;
    }
  } else if (source.id === "changes") {
    const { data } = await api
      .GET("/api/v1/admin/campaign-change-requests/pending")
      .catch(adminReadFailure);
    if (data) {
      total = data.items.length;
      const selected = data.items.slice(offset, offset + 25);
      const parents = await Promise.all(
        selected.map((row) =>
          api
            .GET("/api/v1/admin/campaigns/{campaign_id}", {
              params: { path: { campaign_id: row.campaign_id } },
            })
            .catch(adminReadFailure),
        ),
      );
      if (parents.every((parent) => parent.data))
        items = selected.map((row, i) => ({
          key: row.id,
          campaign: parents[i]!.data!,
          next: "Review change request",
          section: "overview",
        }));
    }
  } else {
    const pause =
      source.id === "paused" && (p.pause === "budget" || p.pause === "other") ? p.pause : undefined;
    const { data } = await readAdminCampaigns(api, {
      status: source.id as Campaign["status"],
      pause,
      q: p.q,
      limit: 25,
      offset,
    }).catch(adminReadFailure);
    items = data?.items.map((campaign) => ({
      key: campaign.id,
      campaign,
      jobCount: campaign.assignment_count,
      next:
        source.id === "pending_review"
          ? "Review campaign details"
          : source.id === "paused"
            ? "Review pause and funding"
            : source.id === "finished"
              ? "View results"
              : source.id === "cancelled"
                ? "See money summary"
                : "View launch checklist",
      section:
        source.id === "finished"
          ? "results"
          : source.id === "cancelled"
            ? "money"
            : (p.section ?? "overview"),
    }));
    total = data?.total;
  }
  const summaries = items
    ? await Promise.all(
        items.map(async ({ campaign, jobCount }) => ({
          jobs: !["artwork", "changes", "installation"].includes(source.id)
            ? Number.isSafeInteger(jobCount) && jobCount! >= 0
              ? jobCount
              : undefined
            : (
                await api
                  .GET("/api/v1/admin/campaign-assignments", {
                    params: { query: { campaign_id: campaign.id, limit: 1 } },
                  })
                  .catch(adminReadFailure)
              ).data?.total,
          commercial: (
            await api
              .GET("/api/v1/admin/campaigns/{campaign_id}/commercial", {
                params: { path: { campaign_id: campaign.id } },
              })
              .catch(adminReadFailure)
          ).data,
        })),
      )
    : [];
  return (
    <div className="mx-auto max-w-6xl">
      {!embedded ? (
        <>
          <PageHeader title="Campaigns" />
          <ViewTabs
            label="Campaign status"
            items={tabs.map((t) => ({
              href: `/admin/campaigns?tab=${t.id}`,
              label: t.title,
              active: t.id === tab.id,
            }))}
          />
          <FilterChips
            label="Campaign source"
            items={tab.sources.map((s) => ({
              href: `/admin/campaigns?tab=${tab.id}&source=${s.id}`,
              label: s.title,
              active: s.id === source.id,
            }))}
          />
        </>
      ) : null}
      {!["artwork", "changes", "installation"].includes(source.id) ? (
        <QueueSearch q={p.q} label="Search campaigns">
          <input type="hidden" name="tab" value={tab.id} />
          <input type="hidden" name="source" value={source.id} />
          {p.pause === "budget" || p.pause === "other" ? (
            <input type="hidden" name="pause" value={p.pause} />
          ) : null}
        </QueueSearch>
      ) : null}
      {!items || summaries.some((summary) => summary.jobs === undefined || !summary.commercial) ? (
        <QueueUnavailable />
      ) : (
        <>
          <p className="text-muted mb-4 text-sm">
            {total} matching{" "}
            {source.id === "artwork"
              ? total === 1
                ? "artwork submission"
                : "artwork submissions"
              : source.id === "changes"
                ? total === 1
                  ? "change request"
                  : "change requests"
                : source.id === "installation"
                  ? total === 1
                    ? "installation submission"
                    : "installation submissions"
                  : total === 1
                    ? "campaign"
                    : "campaigns"}
          </p>
          {!items.length ? (
            <p>Nothing in this list. Choose another status or change the search.</p>
          ) : (
            <div className="grid gap-3">
              {items.map(({ key, campaign, next, section, job }, i) => {
                const evaluation = summaries[i]?.commercial?.budget_check;
                const spent = evaluation?.billing_spend_amount;
                return (
                  <Link
                    key={key}
                    href={`/admin/campaigns/${campaign.id}${job ? `?job=${job}` : ""}#${section}`}
                    className="border-edge hover:bg-raised grid gap-3 rounded-xl border p-4 md:grid-cols-[2fr_1fr_1.5fr]"
                  >
                    <div>
                      <h2 className="font-medium">{campaign.name}</h2>
                      <p className="text-muted text-sm">{campaign.organization.name}</p>
                      <p className="text-muted mt-1 text-sm">
                        {formatDateRange(campaign.start_at, campaign.end_at)}
                      </p>
                      <p className="text-muted mt-1 text-sm">
                        {campaignDay(campaign.start_at, campaign.end_at, campaign.status)}
                      </p>
                    </div>
                    <div>
                      <p className="text-sm">{adminStatus(campaign.status, "campaign")}</p>
                      <p className="text-muted mt-1 text-sm">
                        {summaries[i]?.jobs} driver {summaries[i]?.jobs === 1 ? "job" : "jobs"}
                      </p>
                    </div>
                    <div>
                      {spent != null ? (
                        <p className="text-muted text-xs">
                          {campaignSpendLabel(campaign.status)}:{" "}
                          {formatMoneyExact(spent, campaign.currency)}
                        </p>
                      ) : null}
                      <p className="text-sm">Next: {next}</p>
                    </div>
                  </Link>
                );
              })}
            </div>
          )}
          <Pagination
            total={total ?? 0}
            limit={25}
            offset={offset}
            hrefFor={(n) =>
              `/admin/campaigns?${new URLSearchParams(embedded ? { ...(Object.fromEntries(Object.entries(p).filter(([key, value]) => key !== "source" && key !== "offset" && value !== undefined)) as Record<string, string>), tab: tab.id, [source.id + "_offset"]: String(n) } : { tab: tab.id, source: source.id, q: p.q ?? "", offset: String(n), ...(p.pause === "budget" || p.pause === "other" ? { pause: p.pause } : {}) })}`
            }
          />
        </>
      )}
    </div>
  );
}
