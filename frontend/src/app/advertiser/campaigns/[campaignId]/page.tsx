import type { Metadata } from "next";
import { randomUUID } from "node:crypto";
import Link from "next/link";
import { notFound } from "next/navigation";
import { createApiClient } from "@/lib/api/client";
import { requireRole } from "@/lib/auth/current-user";
import { loadAdvertiserPageData } from "@/lib/advertiser/page-data";
import { DataUnavailable } from "@/components/ui/data-unavailable";
import { PageHeader } from "@/components/ui/page-header";
import { getSessionToken } from "@/lib/auth/session";
import { formatDate, formatDateRange, formatMoney } from "@/lib/format";
import { statusLabel } from "@/lib/campaigns/status";
import { Panel } from "@/components/ui/panel";
import { CampaignMap } from "@/components/campaigns/campaign-map";
import { PerformanceCard } from "@/components/campaigns/performance-card";
import { IconTile } from "@/components/brand/portal-icon";
import { BudgetRemaining } from "@/components/campaigns/budget-remaining";
import { loadCampaignVisuals } from "@/lib/advertiser/campaign-visuals";
import { loadLivePositions } from "@/lib/advertiser/engagement";
import { loadPerformance } from "@/lib/advertiser/performance";
import { campaignDay } from "@/lib/campaigns/day-progress";
import { isOutstandingInvoice, refundWords } from "@/lib/billing/commercial-history";
import { readCampaignCancellationRequests } from "@/lib/api/audit-batch2";
import { isCancellableCampaign } from "@/lib/campaigns/cancellation";
import { quotedGuarantee } from "@/lib/campaigns/guarantee";
import { StatusActions } from "./status-actions";
import { CommercialPanel } from "./commercial-panel";
import { CampaignAssets } from "./campaign-assets";
import { CampaignChangePanel } from "./campaign-change-panel";
import { CampaignCancellationPanel } from "./campaign-cancellation-panel";

export const metadata: Metadata = { title: "Campaign" };
const sentences: Record<string, string> = {
  draft: "Finish setting up your campaign.",
  rejected: "Terrax Media has asked for a few changes.",
  active: "Your campaign is running.",
  paused: "Your campaign is paused. Contact Terrax Media about the next steps.",
  finished: "Your campaign has finished.",
  cancelled: "This campaign has been cancelled.",
};
const tripsWaitForTerrax =
  "Your campaign is running, but cars can’t start new trips until Terrax Media finishes its checks. There is nothing you need to do.";
const pauseSentences = {
  budget: "Your campaign is paused for a budget check. Contact Terrax Media about the next steps.",
  operational:
    "Terrax Media has paused your campaign while it checks an operational issue. Contact Terrax Media about the next steps.",
  unknown: "Your campaign is paused. Contact Terrax Media about the next steps.",
};

export default async function CampaignDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ campaignId: string }>;
  searchParams: Promise<{ commercial_error?: string; details?: string; manage?: string }>;
}) {
  const { campaignId } = await params;
  const query = await searchParams;
  await requireRole("advertiser");
  const api = createApiClient(await getSessionToken());
  const base = `/advertiser/campaigns/${campaignId}`;
  const loaded = await loadAdvertiserPageData(() =>
    api.GET("/api/v1/advertiser/campaigns/{campaign_id}", {
      params: { path: { campaign_id: campaignId } },
    }),
  );
  if (!loaded.available) {
    if (loaded.reason === "missing") notFound();
    return (
      <>
        <PageHeader title="Campaign" />
        <DataUnavailable what="This campaign" reason={loaded.reason} retryHref={base} />
      </>
    );
  }
  const campaign = loaded.data;
  const showPerformance = ["approved", "active", "paused", "finished", "cancelled"].includes(
    campaign.status,
  );
  // A finished or cancelled campaign has no cars on the road: its results stay, the live
  // "on the road now" view does not.
  const live = showPerformance && !["finished", "cancelled"].includes(campaign.status);
  const cancellable = isCancellableCampaign(campaign.status);
  const [
    visuals,
    commercial,
    history,
    changes,
    cancellations,
    livePositions,
    performance,
    designs,
  ] = await Promise.all([
    loadCampaignVisuals(api, campaignId),
    loadAdvertiserPageData(() =>
      api.GET("/api/v1/advertiser/campaigns/{campaign_id}/commercial", {
        params: { path: { campaign_id: campaignId } },
      }),
    ),
    loadAdvertiserPageData(() =>
      api.GET("/api/v1/advertiser/campaigns/{campaign_id}/review-history", {
        params: { path: { campaign_id: campaignId } },
      }),
    ),
    loadAdvertiserPageData(() =>
      api.GET("/api/v1/advertiser/campaigns/{campaign_id}/change-requests", {
        params: { path: { campaign_id: campaignId } },
      }),
    ),
    cancellable
      ? loadAdvertiserPageData(() => readCampaignCancellationRequests(api, campaignId))
      : null,
    live ? loadLivePositions(api, campaignId) : null,
    showPerformance ? loadPerformance(api, campaignId, campaign) : null,
    loadAdvertiserPageData(() =>
      api.GET("/api/v1/advertiser/campaigns/{campaign_id}/design-changes", {
        params: { path: { campaign_id: campaignId } },
      }),
    ),
  ]);
  const promised = commercial.available ? quotedGuarantee(commercial.data.terms) : undefined;
  const count = promised
    ? await loadAdvertiserPageData(() =>
        api.GET("/api/v1/advertiser/campaigns/{campaign_id}/guarantee", {
          params: { path: { campaign_id: campaignId } },
        }),
      )
    : undefined;
  const guarantee = count?.available ? count.data : undefined;
  // A request already sent shows its status instead of a second form (REQ-194).
  const cancellation =
    !cancellable || !cancellations ? null : !cancellations.available ? (
      <DataUnavailable
        what="Your cancellation request"
        reason={cancellations.reason}
        retryHref={base}
        className="mt-6"
        plain
      />
    ) : (
      <CampaignCancellationPanel
        campaignId={campaign.id}
        campaignName={campaign.name}
        pendingThreadId={
          cancellations.data.items.find(
            (item) =>
              item.category === "campaign_cancellation" &&
              (item.status === "open" || item.status === "answered"),
          )?.id
        }
      />
    );
  const { artwork, areas } = visuals;
  const creativeItems = artwork.available ? artwork.data.items : [];
  const artworkReasons = new Map(
    await Promise.all(
      creativeItems
        .filter((item) => item.status === "rejected")
        .map(async (item) => {
          const result = await loadAdvertiserPageData(() =>
            api.GET(
              "/api/v1/advertiser/campaigns/{campaign_id}/creatives/{creative_id}/review-history",
              {
                params: {
                  path: { campaign_id: campaignId, creative_id: item.id },
                  query: { limit: 1 },
                },
              },
            ),
          );
          return [
            item.id,
            result.available ? (result.data.items[0]?.rejection_reason ?? undefined) : undefined,
          ] as const;
        }),
    ),
  );
  const terminal = ["finished", "cancelled"].includes(campaign.status);
  const artworkAuthorityAvailable =
    campaign.status === "active" || (commercial.available && "production_start" in commercial.data);
  const artworkLocked =
    campaign.status === "active" ||
    (commercial.available && Boolean(commercial.data.production_start?.started_at));
  const positions =
    livePositions?.available && livePositions.data.campaign_id === campaignId
      ? livePositions.data.positions
      : null;
  const assets = await CampaignAssets({
    api,
    campaignId,
    campaignName: campaign.name,
    items: creativeItems,
    designs: designs.available ? designs.data : undefined,
    invoices: commercial.available ? (commercial.data.invoices ?? []) : [],
    canWrite: !terminal,
    locked: artworkLocked,
    changeAvailable: artworkAuthorityAvailable,
    available: artwork.available,
    reasons: artworkReasons,
  });
  const editable = ["draft", "rejected"].includes(campaign.status);
  const changeable = ["approved", "active", "paused"].includes(campaign.status);
  // The campaign's own invoice: a new design is paid from its own link.
  const invoice = commercial.available
    ? commercial.data.invoices?.find((item) => !item.design_change_id && isOutstandingInvoice(item))
    : undefined;
  const owed = Number((commercial.available && commercial.data.amount_owed) || 0);
  const stillToPay = owed > 0 ? `${formatMoney(owed, campaign.currency)} is still to pay.` : "";
  const payInvoice = invoice && {
    label: "Pay invoice",
    href: `/advertiser/billing/${campaignId}/invoices/${invoice.id}`,
  };
  /** What an approved campaign waits for besides the money. */
  let waitsFor = "";
  let next = { label: "See results", href: `${base}/report` };
  if (campaign.status === "cancelled")
    next = { label: "View invoices", href: `/advertiser/billing#campaign-${campaignId}` };
  else if (campaign.status === "paused")
    next = { label: "Contact Terrax Media", href: "/advertiser/help" };
  else if (!terminal && campaign.status !== "active") {
    if (editable && (!campaign.start_at || !campaign.end_at || !campaign.budget_amount))
      next = { label: "Add campaign details", href: `${base}/edit` };
    else if (editable && areas.available && areas.data.total === 0)
      next = { label: "Choose your area", href: `${base}/map` };
    else if (!commercial.available || !artwork.available || (editable && !areas.available)) {
      next = { label: "Try again", href: base };
      waitsFor = "We couldn’t load the next step.";
    } else if (!creativeItems.length) {
      next = {
        label: "Add your artwork",
        href: `/advertiser/campaigns/new?campaignId=${campaignId}`,
      };
      waitsFor = "Add your artwork to continue.";
    } else if (
      editable &&
      creativeItems.some((item) => ["draft", "rejected"].includes(item.status))
    )
      next = {
        label: "Add or update artwork",
        href: `/advertiser/campaigns/new?campaignId=${campaignId}`,
      };
    else if (editable) next = { label: "Review and submit", href: `${base}?manage=review#manage` };
    // D220: the quotation and payment come once Terrax Media has approved the campaign.
    else if (campaign.status !== "approved")
      next = { label: "View campaign details", href: `${base}?details=quotation#quotation` };
    else if (!commercial.data.terms && commercial.data.revisions?.length) {
      next = {
        label: "Review your quotation",
        href: `${base}?details=quotation#quotation`,
      };
      waitsFor = "Review your quotation to continue.";
    } else if (!commercial.data.terms) {
      const requested = Boolean(commercial.data.quote_request);
      next = {
        label: requested ? "View campaign details" : "Request a quotation",
        href: `${base}?details=quotation#quotation`,
      };
      waitsFor = requested
        ? "Terrax Media is preparing your quotation."
        : "Request your quotation to continue.";
    } else if (
      !artworkLocked &&
      creativeItems.some((item) => ["draft", "rejected"].includes(item.status))
    ) {
      next = {
        label: "Add or update artwork",
        href: `/advertiser/campaigns/new?campaignId=${campaignId}`,
      };
      waitsFor = "Add or update your artwork to continue.";
    } else if (payInvoice) next = payInvoice;
    else {
      next = { label: "View campaign details", href: `${base}?details=quotation#quotation` };
      waitsFor = owed
        ? "Terrax Media is preparing your invoice."
        : "Terrax Media is arranging the next steps.";
    }
  }
  if (payInvoice && !["draft", "rejected", "pending_review", "approved"].includes(campaign.status))
    next = payInvoice;
  const tripsStopped = commercial.available && commercial.data.trips_stopped;
  const status =
    campaign.status === "approved"
      ? [
          "Your campaign is approved.",
          waitsFor,
          stillToPay && `${stillToPay} Your campaign can’t start until it is paid in full.`,
        ]
      : campaign.status === "active" && tripsStopped
        ? stillToPay
          ? [stillToPay, "Cars can’t start new trips until it is paid."]
          : [tripsWaitForTerrax]
        : [
            campaign.status === "paused"
              ? pauseSentences[campaign.pause_kind ?? "unknown"]
              : sentences[campaign.status],
            stillToPay,
            commercial.available
              ? refundWords(commercial.data.refund, campaign.currency)
              : campaign.status === "active" &&
                "We couldn’t check whether anything is left to pay. Refresh the page to try again.",
          ];
  return (
    <div className="animate-rise">
      <section className="portal-hero mb-6" aria-label="Next step">
        <div className="portal-hero-copy">
          <p className="mb-3 text-sm font-semibold text-[#c8f6d0]">
            {statusLabel[campaign.status]}
          </p>
          <h1 className="font-display max-w-2xl text-3xl font-semibold md:text-4xl">
            {campaign.name}
          </h1>
          <p className="mt-3 text-base text-[#e4f0df]">
            {formatDateRange(campaign.start_at, campaign.end_at)}
          </p>
          <p className="mt-2 text-sm font-semibold text-[#f2c94c]">
            {campaignDay(campaign.start_at, campaign.end_at, campaign.status)}
          </p>
          {campaign.status !== "pending_review" ? (
            <p className="mt-4 text-sm text-[#e4f0df]">{status.filter(Boolean).join(" ")}</p>
          ) : null}
          <Link href={next.href} className="brand-action mt-5">
            {next.label}
          </Link>
        </div>
        <div className="portal-hero-art" aria-hidden="true" />
      </section>
      {performance ? (
        <div className={live ? "mb-6 grid gap-5 lg:grid-cols-2" : "mb-6 grid gap-5"}>
          {live ? (
            <Panel className="overflow-hidden">
              <div className="border-edge flex items-center justify-between gap-3 border-b px-5 py-4">
                <h2 className="font-semibold">On the road now</h2>
                <a href={base} className="text-green text-sm font-semibold">
                  Refresh
                </a>
              </div>
              <div className="h-64">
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
                    The campaign area couldn&apos;t be loaded.{" "}
                    <Link href={base} className="underline">
                      Try again
                    </Link>
                  </p>
                )}
              </div>
              <p className="text-muted px-5 py-4 text-sm">
                {positions === null
                  ? "Car positions couldn't be loaded. Refresh to try again."
                  : positions.length === 0
                    ? "No cars on the road right now"
                    : `${positions.length} ${positions.length === 1 ? "car" : "cars"} on the road · as of about 15 minutes ago`}
              </p>
              <p className="text-muted px-5 pb-4 text-sm">
                {areas.available ? areas.data.items.map((area) => area.name).join(" · ") : ""}{" "}
                <Link href={`${base}/map`} className="text-green font-semibold">
                  See your campaign areas
                </Link>
              </p>
            </Panel>
          ) : null}
          <Panel>
            <PerformanceCard
              {...performance}
              cars={live ? (positions?.length ?? null) : undefined}
              retryHref={base}
            />
          </Panel>
        </div>
      ) : null}
      {assets}
      <Panel className="mb-7 flex items-start gap-4 p-5 md:p-6">
        <IconTile name="wallet" tone="gold" />
        <div className="min-w-0 flex-1">
          <h2 className="text-sm">Budget</h2>
          <BudgetRemaining campaign={campaign} />
        </div>
      </Panel>
      <p className="mb-6 text-sm">
        <Link
          href={`/advertiser/billing#campaign-${campaignId}`}
          className="text-green font-semibold"
        >
          View invoices in Billing
        </Link>
      </p>
      <div className="grid gap-4">
        <details
          id="details"
          className="brand-disclosure min-w-0"
          open={Boolean(query.details || query.commercial_error)}
        >
          <summary>
            Details{" "}
            <span className="text-muted mr-5 ml-auto hidden text-sm font-normal md:inline">
              Quotation, dates and artwork
            </span>
          </summary>
          <div className="disclosure-body">
            <dl className="mb-6 grid gap-5 text-sm sm:grid-cols-2">
              <div>
                <dt className="text-muted">About this campaign</dt>
                <dd className="mt-1">{campaign.description || campaign.name}</dd>
              </div>
              <div>
                <dt className="text-muted">Total budget</dt>
                <dd className="mt-1 font-semibold">
                  {formatMoney(campaign.budget_amount, campaign.currency)}
                </dd>
              </div>
            </dl>
            <div id="quotation" className="scroll-mt-24">
              {commercial.available ? (
                <CommercialPanel
                  campaignId={campaign.id}
                  campaignStatus={campaign.status}
                  commercial={commercial.data}
                  guarantee={guarantee}
                  error={
                    query.commercial_error
                      ? "That request didn't go through. Please try again."
                      : undefined
                  }
                />
              ) : (
                <DataUnavailable
                  what="Your quotation"
                  reason={commercial.reason}
                  retryHref={base}
                  plain
                />
              )}
            </div>
            {history.available ? (
              history.data.items.length ? (
                <section className="mt-6">
                  <h2 className="font-semibold">Campaign updates</h2>
                  <ul className="mt-3 grid gap-2 text-sm">
                    {history.data.items.map((event) => (
                      <li key={event.id}>
                        <span>
                          {statusLabel[event.new_status]} · {formatDate(event.created_at)}
                        </span>
                        {event.rejection_reason ? (
                          <p className="text-coral mt-1">{event.rejection_reason}</p>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                </section>
              ) : null
            ) : (
              <DataUnavailable
                what="Campaign updates"
                reason={history.reason}
                retryHref={base}
                className="mt-6"
                plain
              />
            )}
          </div>
        </details>
        {!terminal ? (
          <details id="manage" className="brand-disclosure" open={Boolean(query.manage)}>
            <summary>
              Manage{" "}
              <span className="text-muted mr-5 ml-auto hidden text-sm font-normal md:inline">
                Changes and cancellation
              </span>
            </summary>
            <div className="disclosure-body">
              {editable ? (
                <StatusActions campaignId={campaign.id} status={campaign.status} />
              ) : null}
              {changes.available ? (
                changeable || changes.data.items.length ? (
                  <CampaignChangePanel
                    campaignId={campaign.id}
                    clientRequestId={randomUUID()}
                    currency={campaign.currency}
                    requests={changes.data.items}
                    guarantee={guarantee ?? promised}
                    editable={changeable}
                    amountOwed={
                      commercial.available ? (commercial.data.amount_owed ?? "0") : undefined
                    }
                  />
                ) : null
              ) : (
                <DataUnavailable
                  what="Campaign changes"
                  reason={changes.reason}
                  retryHref={base}
                  plain
                />
              )}
              {cancellation}
            </div>
          </details>
        ) : null}
      </div>
    </div>
  );
}
