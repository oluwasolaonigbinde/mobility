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
import { formatDate, formatDateRange, formatDateTime, formatMoney } from "@/lib/format";
import { statusLabel } from "@/lib/campaigns/status";
import { Panel } from "@/components/ui/panel";
import { CampaignMap } from "@/components/campaigns/campaign-map";
import { PerformanceCard } from "@/components/campaigns/performance-card";
import { BudgetRemaining } from "@/components/campaigns/budget-remaining";
import { moneyMinor } from "@/lib/advertiser/budget-display";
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
const tripsWaitForTerrax =
  "Your campaign is running, but cars can’t start new trips until Terrax Media finishes its checks.";
const pauseReasons = {
  budget: "Your campaign is paused for a budget check.",
  operational: "Terrax Media has paused your campaign while it checks an operational issue.",
  unknown: "",
};

export default async function CampaignDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ campaignId: string }>;
  searchParams: Promise<{ details?: string; manage?: string }>;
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
  const live = ["active", "paused"].includes(campaign.status);
  // A finished campaign keeps its results but has no cars on the road. A cancelled one has
  // no results to show here (D159); its reports stay under Reports.
  const showPerformance = live || campaign.status === "finished";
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
        className="basis-full"
        plain
      />
    ) : (
      <CampaignCancellationPanel
        campaignId={campaign.id}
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
  const { status } = campaign;
  const editable = status === "draft" || status === "rejected";
  const changeable = ["approved", "active", "paused"].includes(status);
  const money = commercial.available ? commercial.data : undefined;
  const invoices = money?.invoices ?? [];
  const latestDesign = designs.available ? designs.data.items[0] : undefined;
  // The campaign's own invoice: a new design is paid from its own link.
  const invoice = invoices.find((item) => !item.design_change_id && isOutstandingInvoice(item));
  const designInvoice = invoices.find(
    (item) =>
      latestDesign && item.design_change_id === latestDesign.id && isOutstandingInvoice(item),
  );
  const owed = Number(money?.amount_owed || 0);
  const stillToPay = owed > 0 ? `${formatMoney(owed, campaign.currency)} is still to pay.` : "";
  const invoiceHref = (id: string) => `/advertiser/billing/${campaignId}/invoices/${id}`;
  const payInvoice = invoice && { label: "Pay invoice", href: invoiceHref(invoice.id) };
  // Submitting the campaign sends its draft artwork too; one sent back needs replacing.
  const unsent = creativeItems.filter(
    (item) => item.status === "rejected" || (item.status === "draft" && !editable),
  );
  const sendArtwork = unsent.length
    ? {
        label: unsent.some((item) => item.status === "rejected")
          ? "Replace your artwork"
          : "Send your artwork",
        href: "#campaign-assets",
      }
    : undefined;
  const addArtwork = {
    label: "Add your artwork",
    href: `/advertiser/campaigns/new?campaignId=${campaignId}&step=artwork`,
  };
  const newDesign =
    latestDesign?.step === "priced"
      ? { label: "See the price for your new design", href: "#change-design" }
      : designInvoice &&
          (latestDesign?.printing_started_at || latestDesign?.step === "awaiting_payment")
        ? { label: "Pay for the new design", href: invoiceHref(designInvoice.id) }
        : latestDesign?.closed_as === "sent_back" &&
            designs.available &&
            designs.data.replaceable_creative_ids.length
          ? { label: "Send another design", href: "#change-design" }
          : undefined;
  const designSentBack =
    newDesign && latestDesign?.closed_as === "sent_back" ? "Your new design was sent back." : "";
  const refundUntil =
    changeable && money?.printing_from
      ? `Printing can start after ${formatDateTime(money.printing_from)}. You can cancel for a refund until then.`
      : "";
  const agreedOutside = !money?.terms && money?.quote_request?.source === "external_recorded";
  const recordingPrice = "Terrax Media is recording the price you agreed with them.";
  /** What the campaign waits for besides the money. */
  let waitsFor = "";
  /** The one thing to do now; nothing while there is nothing to do. */
  let next: { label: string; href: string } | undefined;
  /** An editable campaign that still lacks something review needs. */
  let unfinished = false;
  const couldntLoad = () => {
    next = { label: "Try again", href: base };
    waitsFor = "We couldn’t load the next step.";
  };
  if (editable) {
    if (
      !campaign.start_at ||
      !campaign.end_at ||
      !moneyMinor(campaign.budget_amount) ||
      !campaign.cars_wanted
    ) {
      next = { label: "Add campaign details", href: `${base}/edit` };
      unfinished = true;
    } else if (
      areas.available &&
      !areas.data.items.some(({ zone_type }) => zone_type === "target")
    ) {
      next = { label: "Choose your area", href: `${base}/map` };
      unfinished = true;
    } else if (!money || !artwork.available || !areas.available) couldntLoad();
    // With everything in place, "Submit for review" right below is the next step.
    else next = creativeItems.length ? sendArtwork : addArtwork;
  } else if (status === "pending_review") {
    if (artwork.available && !creativeItems.length) next = addArtwork;
  } else if (status === "approved") {
    if (!money || !artwork.available) couldntLoad();
    else if (!creativeItems.length) {
      next = addArtwork;
      waitsFor = agreedOutside
        ? `${recordingPrice} Add your artwork while you wait.`
        : money.terms || money.revisions?.length
          ? "Add your artwork to continue."
          : "Terrax Media is preparing your quotation. Add your artwork while you wait.";
    }
    // D220: the quotation and payment come once Terrax Media has approved the campaign.
    else if (!agreedOutside && !money.terms && money.revisions?.length) {
      next = { label: "Review your quotation", href: "#quotation" };
      waitsFor = "Review your quotation to continue.";
      if (!artworkLocked && sendArtwork) waitsFor += ` ${sendArtwork.label} too.`;
    } else if (!money.terms) {
      waitsFor = agreedOutside ? recordingPrice : "Terrax Media is preparing your quotation.";
      if (!artworkLocked && sendArtwork) {
        next = sendArtwork;
        waitsFor += ` ${sendArtwork.label} while you wait.`;
      }
    } else if (!artworkLocked && sendArtwork) {
      next = sendArtwork;
      waitsFor = `${sendArtwork.label} to continue.`;
    } else if (payInvoice) next = payInvoice;
    else if (newDesign) {
      next = newDesign;
      waitsFor = designSentBack;
    } else if (owed) waitsFor = "Terrax Media is preparing your invoice.";
    else if (refundUntil)
      next = {
        label: "Start production early",
        href: `${base}?details=quotation#earlier-start`,
      };
    else waitsFor = "Terrax Media is arranging the next steps.";
  } else if (payInvoice) next = payInvoice;
  else if (status === "active") next = newDesign;
  else if (status === "paused")
    next = newDesign ?? { label: "Contact Terrax Media", href: "/advertiser/help" };
  else if (status === "finished") next = { label: "See reports", href: `${base}/report` };
  else if (invoices.length)
    next = { label: "View invoices", href: `/advertiser/billing#campaign-${campaignId}` };

  const askedFor =
    status === "rejected" && history.available
      ? history.data.items.find((event) => event.new_status === "rejected")?.rejection_reason
      : undefined;
  let news: (string | false | undefined)[];
  if (editable)
    news = [
      status === "rejected" &&
        (askedFor
          ? `Terrax Media asked for a change: ${askedFor}`
          : "Terrax Media has asked for a few changes."),
      Boolean(askedFor) &&
        next === sendArtwork &&
        unsent.some((item) => item.status === "rejected") &&
        "Your artwork needs a change too.",
      waitsFor,
    ];
  else if (status === "pending_review")
    news = [
      "Terrax Media is checking your campaign. You can’t change its details until they finish. You’ll get a notification.",
    ];
  else if (status === "approved")
    news = [
      waitsFor,
      stillToPay && `${stillToPay} Your campaign can’t start until it is paid in full.`,
      refundUntil,
    ];
  else if (status === "active" && money?.trips_stopped)
    news = stillToPay
      ? [stillToPay, "Cars can’t start new trips until it is paid."]
      : [tripsWaitForTerrax, next ? designSentBack : "There is nothing you need to do."];
  else
    news = [
      status === "paused" && pauseReasons[campaign.pause_kind ?? "unknown"],
      status === "paused" &&
        (payInvoice || newDesign) &&
        "Contact Terrax Media about the next steps.",
      next === newDesign && designSentBack,
      stillToPay,
      money
        ? refundWords(money.refund, campaign.currency)
        : status === "active" &&
          "We couldn’t check whether anything is left to pay. Refresh the page to try again.",
      refundUntil,
    ];
  const message = news.filter(Boolean).join(" ");

  // Under the hero until it is accepted and paid for, then with the other details.
  const quotationFirst = status === "approved" && Boolean(money) && (!money?.terms || owed > 0);
  const quotation = (
    <div id="quotation" className="scroll-mt-24">
      {money ? (
        <CommercialPanel
          campaignId={campaign.id}
          campaignStatus={status}
          commercial={money}
          guarantee={guarantee}
        />
      ) : (
        <DataUnavailable
          what="Your quotation"
          reason={commercial.available ? "operational" : commercial.reason}
          retryHref={base}
          plain
        />
      )}
    </div>
  );
  const updates = history.available ? history.data.items : [];
  // One entry that says what the hero says already is no history.
  const showUpdates =
    !history.available ||
    updates.length > 1 ||
    updates.some((event) => event.new_status !== status || event.rejection_reason);
  const showDetails = !quotationFirst || Boolean(campaign.description) || showUpdates;
  const showChanges =
    !terminal && (changes.available ? changeable || changes.data.items.length > 0 : changeable);
  return (
    <div className="animate-rise">
      <section className="portal-hero portal-hero-plain mb-6" aria-label="Next step">
        <div className="portal-hero-copy">
          <p className="mb-3 text-sm font-semibold text-[#c8f6d0]">{statusLabel[status]}</p>
          <h1 className="font-display text-3xl font-semibold md:text-4xl">{campaign.name}</h1>
          <p className="mt-3 text-base text-[#e4f0df]">
            {formatDateRange(campaign.start_at, campaign.end_at)}
          </p>
          <p className="mt-2 text-sm font-semibold text-[#f2c94c]">
            {campaignDay(campaign.start_at, campaign.end_at, status)}
          </p>
          {message ? <p className="mt-4 text-base text-[#e4f0df]">{message}</p> : null}
          {next ? (
            <Link href={next.href} className="brand-action mt-5">
              {next.label}
            </Link>
          ) : null}
        </div>
      </section>
      {editable ? (
        <Panel className="mb-6 p-5">
          <StatusActions campaignId={campaign.id} status={status} ready={!unfinished} />
        </Panel>
      ) : null}
      {quotationFirst ? <Panel className="mb-6 p-5 md:p-6">{quotation}</Panel> : null}
      {performance ? (
        <div className={live ? "mb-6 grid gap-5 lg:grid-cols-2" : "mb-6 grid gap-5"}>
          {live ? (
            <Panel className="overflow-hidden">
              <div className="border-edge flex min-h-14 items-center justify-between gap-3 border-b px-5">
                <h2 className="font-semibold">On the road now</h2>
                <a
                  href={base}
                  className="text-green inline-flex min-h-11 items-center text-sm font-semibold"
                >
                  Refresh
                </a>
              </div>
              {areas.available ? (
                <div className="h-64">
                  <CampaignMap
                    areas={areas.data.items.map(({ id, name, geometry, zone_type }) => ({
                      id,
                      name,
                      geometry,
                      zone_type,
                    }))}
                    positions={positions ?? []}
                  />
                </div>
              ) : (
                <p className="text-muted px-5 pt-4 text-sm">
                  The campaign area couldn&apos;t be loaded.{" "}
                  <a href={base} className="text-green font-semibold">
                    Try again
                  </a>
                </p>
              )}
              <div className="text-muted grid gap-1 px-5 py-4 text-sm">
                <p>
                  {positions === null ? (
                    <>
                      Car positions couldn&apos;t be loaded.{" "}
                      <a href={base} className="text-green font-semibold">
                        Try again
                      </a>
                    </>
                  ) : positions.length ? (
                    "As of about 15 minutes ago"
                  ) : (
                    "No cars on the road right now"
                  )}
                </p>
                {areas.available && areas.data.items.length ? (
                  <p>{areas.data.items.map((area) => area.name).join(", ")}</p>
                ) : null}
              </div>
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
      <Panel className="mb-6 p-5">
        <div className="flex items-start justify-between gap-4">
          <div className="min-w-0">
            <h2 className="text-muted text-sm font-normal">Budget</h2>
            <BudgetRemaining campaign={campaign} />
          </div>
          {invoices.length ? (
            <Link
              href={`/advertiser/billing#campaign-${campaignId}`}
              className="text-green inline-flex min-h-11 items-center text-sm font-semibold"
            >
              Invoices
            </Link>
          ) : null}
        </div>
        {money?.terms && !terminal ? (
          <p className="text-muted mt-3 text-sm">
            We&apos;ll email you if extra charges take you past your agreed price.
          </p>
        ) : null}
      </Panel>
      <div className="grid gap-4">
        {showDetails ? (
          <details id="details" className="brand-disclosure min-w-0" open={Boolean(query.details)}>
            <summary>{quotationFirst ? "Details" : "Quotation and details"}</summary>
            <div className="disclosure-body grid gap-6">
              {quotationFirst ? null : quotation}
              {campaign.description ? (
                <section>
                  <h2 className="font-semibold">About this campaign</h2>
                  <p className="mt-2 text-sm whitespace-pre-line">{campaign.description}</p>
                </section>
              ) : null}
              {!showUpdates ? null : history.available ? (
                <section>
                  <h2 className="font-semibold">Campaign updates</h2>
                  <ul className="divide-edge/60 mt-2 max-w-xl divide-y text-sm">
                    {updates.map((event) => (
                      <li key={event.id} className="py-2">
                        <div className="flex justify-between gap-4">
                          <span>{statusLabel[event.new_status]}</span>
                          <span className="text-muted">{formatDate(event.created_at)}</span>
                        </div>
                        {event.rejection_reason ? (
                          <p className="text-coral mt-1">{event.rejection_reason}</p>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                </section>
              ) : (
                <DataUnavailable
                  what="Campaign updates"
                  reason={history.reason}
                  retryHref={base}
                  plain
                />
              )}
            </div>
          </details>
        ) : null}
        {showChanges || cancellation ? (
          <details id="manage" className="brand-disclosure" open={Boolean(query.manage)}>
            <summary>Change or cancel</summary>
            <div className="disclosure-body flex flex-wrap gap-3">
              {!showChanges ? null : changes.available ? (
                <CampaignChangePanel
                  campaignId={campaign.id}
                  clientRequestId={randomUUID()}
                  currency={campaign.currency}
                  current={campaign}
                  requests={changes.data.items}
                  guarantee={guarantee ?? promised}
                  editable={changeable}
                  amountOwed={money ? (money.amount_owed ?? "0") : undefined}
                />
              ) : (
                <DataUnavailable
                  what="Campaign changes"
                  reason={changes.reason}
                  retryHref={base}
                  className="basis-full"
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
