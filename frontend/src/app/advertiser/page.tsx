import type { Metadata } from "next";
import type { ReactNode } from "react";
import Link from "next/link";
import { requireRole } from "@/lib/auth/current-user";
import { createApiClient } from "@/lib/api/client";
import { getSessionToken } from "@/lib/auth/session";
import { formatCount, formatDateRange } from "@/lib/format";
import { Panel } from "@/components/ui/panel";
import { DataUnavailable } from "@/components/ui/data-unavailable";
import { loadAllAdvertiserPages } from "@/lib/advertiser/page-data";
import { loadCampaignAreas } from "@/lib/advertiser/campaign-visuals";
import { loadLivePositions } from "@/lib/advertiser/engagement";
import { loadPerformance } from "@/lib/advertiser/performance";
import { CampaignArtwork } from "@/components/campaigns/campaign-artwork";
import { CampaignMap } from "@/components/campaigns/campaign-map";
import { campaignBudgets, wholeMoney } from "@/lib/advertiser/budget-display";
import { PerformanceCard, Trend } from "@/components/campaigns/performance-card";
import { campaignDay } from "@/lib/campaigns/day-progress";

export const metadata: Metadata = { title: "Home" };

export default async function AdvertiserOverviewPage() {
  const me = await requireRole("advertiser");
  const api = createApiClient(await getSessionToken());
  const inventory = await loadAllAdvertiserPages((offset) =>
    api.GET("/api/v1/advertiser/campaigns", {
      params: { query: { limit: 100, offset } },
    }),
  );
  const campaigns = inventory.available
    ? inventory.data.filter((campaign) => campaign.status === "active")
    : [];
  const loadCard = async (campaign: (typeof campaigns)[number]) => {
    const [areas, live, performance] = await Promise.all([
      loadCampaignAreas(api, campaign.id),
      loadLivePositions(api, campaign.id),
      loadPerformance(api, campaign.id, campaign),
    ]);
    return { campaign, areas, live, performance };
  };
  const cards: Awaited<ReturnType<typeof loadCard>>[] = [];
  for (let index = 0; index < campaigns.length; index += 4)
    cards.push(...(await Promise.all(campaigns.slice(index, index + 4).map(loadCard))));
  const liveAvailable =
    inventory.available &&
    cards.every(({ campaign, live }) => live.available && live.data.campaign_id === campaign.id);
  const carCount = liveAvailable
    ? cards.reduce(
        (total, card) => total + (card.live.available ? card.live.data.positions.length : 0),
        0,
      )
    : null;
  const budgets = inventory.available ? campaignBudgets(campaigns) : [];
  const included = cards.filter(
    (c) => !c.performance.fallback && c.performance.estimatedViews !== null,
  );
  const views =
    inventory.available && included.length
      ? included.reduce((n, c) => n + Number(c.performance.estimatedViews), 0)
      : null;
  const priorViews =
    included.length &&
    included.every((c) => c.performance.viewChange !== null && c.performance.priorViews !== null)
      ? included.reduce((n, c) => n + c.performance.priorViews!, 0)
      : null;
  const company = me.advertiser_organization?.name ?? me.user.full_name;
  const empty = inventory.available && !inventory.data.length;
  const noneRunning = inventory.available && !campaigns.length;
  return (
    <div className="animate-rise mx-auto max-w-6xl">
      <section className="portal-hero mb-6">
        <div className="portal-hero-copy">
          <h1>
            {empty ? "Welcome to Cardvert," : "Welcome back,"} <em>{company}</em>
          </h1>
          {empty ? (
            <p className="mt-3 text-base leading-7 text-[#e4f0df] md:text-lg">
              Set up your first campaign.
            </p>
          ) : null}
          <Link href="/advertiser/campaigns/new" className="brand-action mt-5">
            New campaign
          </Link>
        </div>
        <div className="portal-hero-art" aria-hidden="true" />
      </section>
      {noneRunning ? null : (
        <section
          aria-label="Running campaign figures"
          className="rounded-panel border-edge bg-edge shadow-panel mb-8 grid grid-cols-2 gap-px overflow-hidden border lg:grid-cols-4"
        >
          <Figure label="Running campaigns">
            <Amount>{inventory.available ? formatCount(campaigns.length) : "—"}</Amount>
          </Figure>
          <Figure
            label="Cars on the road"
            note={carCount === null ? undefined : "As of about 15 minutes ago"}
          >
            <Amount>{formatCount(carCount)}</Amount>
          </Figure>
          <Figure label="Campaign budget">
            {budgets.length ? (
              budgets.map((b) => (
                <div key={b.currency} className="mb-2 last:mb-0">
                  <Amount>{wholeMoney(b.remaining, b.currency)}</Amount>
                  <p className="text-muted text-sm break-words">
                    left of {wholeMoney(b.budget, b.currency)}
                  </p>
                </div>
              ))
            ) : (
              <Amount>—</Amount>
            )}
          </Figure>
          <Figure label="Campaign performance" note="estimated views, last 7 days">
            <Amount>{formatCount(views)}</Amount>
            <Trend
              value={
                views !== null && priorViews ? ((views - priorViews) / priorViews) * 100 : null
              }
            />
          </Figure>
        </section>
      )}
      {!inventory.available ? (
        <DataUnavailable what="Your campaigns" reason={inventory.reason} retryHref="/advertiser" />
      ) : empty ? null : (
        <section aria-label="On the road now">
          <div className="mb-3 flex min-h-11 items-center justify-between gap-3">
            {campaigns.length ? (
              <h2 className="font-display text-xl font-semibold">On the road now</h2>
            ) : (
              <p>No campaigns running.</p>
            )}
            <Link
              href="/advertiser/campaigns"
              className="text-green inline-flex min-h-11 items-center text-sm font-semibold"
            >
              All campaigns
            </Link>
          </div>
          <div className="grid gap-6">
            {cards.map(({ campaign, areas, live, performance }) => {
              const positions =
                live.available && live.data.campaign_id === campaign.id
                  ? live.data.positions
                  : null;
              return (
                <Panel key={campaign.id} className="portal-card overflow-hidden">
                  <div className="campaign-card-visuals">
                    <div>
                      <CampaignArtwork name={campaign.name} fileId={campaign.preview_file_id} />
                    </div>
                    <div className="border-edge relative sm:border-l">
                      <div className="relative min-h-48 flex-1">
                        {areas.available ? (
                          <CampaignMap
                            areas={areas.data.items.map(({ id, name, geometry, zone_type }) => ({
                              id,
                              name,
                              geometry,
                              zone_type,
                            }))}
                            positions={positions ?? []}
                          />
                        ) : (
                          <p className="text-muted p-5 text-sm">
                            Campaign areas couldn&apos;t be loaded.{" "}
                            <a href="/advertiser" className="text-green font-semibold">
                              Try again
                            </a>
                          </p>
                        )}
                      </div>
                      {positions !== null && positions.length > 0 ? (
                        <a
                          href="/advertiser"
                          className="text-green border-edge border-t bg-white px-3 py-2 text-right text-sm font-semibold"
                        >
                          Refresh
                        </a>
                      ) : null}
                      {positions !== null && positions.length === 0 ? (
                        <p className="text-muted border-edge border-t bg-white p-2 text-center text-sm">
                          No cars on the road right now
                        </p>
                      ) : null}
                      {positions === null ? (
                        <p className="text-muted border-edge border-t bg-white p-2 text-center text-sm">
                          Car positions couldn&apos;t be loaded.{" "}
                          <a href="/advertiser" className="text-green font-semibold">
                            Try again
                          </a>
                        </p>
                      ) : null}
                    </div>
                  </div>
                  {/* The whole strip opens the campaign; the link is named by the campaign alone. */}
                  <div className="group border-edge relative border-y p-4 md:px-5">
                    <h3 className="font-display group-hover:text-green text-lg font-semibold">
                      <Link
                        href={`/advertiser/campaigns/${campaign.id}`}
                        className="after:absolute after:inset-0"
                      >
                        {campaign.name}
                      </Link>
                    </h3>
                    <span className="text-muted mt-1 flex flex-wrap gap-x-5 text-sm">
                      <span>{formatDateRange(campaign.start_at, campaign.end_at)}</span>
                      <span>
                        {campaignDay(campaign.start_at, campaign.end_at, campaign.status)}
                      </span>
                    </span>
                    {areas.available && areas.data.items.length ? (
                      <span className="text-muted mt-1 block text-sm">
                        {areas.data.items.map((area) => area.name).join(", ")}
                      </span>
                    ) : null}
                  </div>
                  <PerformanceCard
                    {...performance}
                    cars={positions?.length ?? null}
                    retryHref="/advertiser"
                    compact
                  />
                </Panel>
              );
            })}
          </div>
        </section>
      )}
    </div>
  );
}

function Figure({ label, note, children }: { label: string; note?: string; children: ReactNode }) {
  return (
    <div className="bg-panel min-w-0 p-4 md:p-5">
      <p className="text-muted text-sm">{label}</p>
      {children}
      {note ? <p className="text-muted text-sm">{note}</p> : null}
    </div>
  );
}

const Amount = ({ children }: { children: ReactNode }) => (
  <p className="font-display mt-1 text-[clamp(1.125rem,4.5vw,1.875rem)] font-semibold break-words">
    {children}
  </p>
);
