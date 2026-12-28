import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import {
  ActionDialog,
  DialogField,
  MoreMenu,
  type MoreItem,
} from "@/components/staff/action-dialog";
import { ActivityList } from "@/components/staff/activity-list";
import { Chip, type ChipTone } from "@/components/staff/chips";
import { CAMPAIGN_STATUS } from "@/lib/staff/campaign-status";
import { DataTable, TableToolbar, type Column } from "@/components/staff/data-table";
import { ListFoot } from "@/components/staff/list-foot";
import { NewDesignMark, newDesignNote } from "@/components/staff/new-design-mark";
import { RecordHeader } from "@/components/staff/record-header";
import { NamedActions } from "@/lib/staff/named-actions";
import { Facts, Panel } from "@/components/staff/review-layout";
import { RouteLine, type Stop } from "@/components/staff/route-line";
import { Empty, Unavailable } from "@/components/staff/states";
import { Pagination } from "@/components/ui/pagination";
import { FilterChips, ViewTabs } from "@/components/ui/tabs";
import { earlyEndLines } from "@/lib/assignments/job-end";
import { HeldUpNote } from "@/components/staff/held-up-note";
import { fittingLines, jobBlocker, tripsStoppedBy } from "@/lib/assignments/start-message";
import { adminValueFailure } from "@/lib/api/admin-read";
import { createApiClient } from "@/lib/api/client";
import { ApiError } from "@/lib/api/errors";
import type { components } from "@/lib/api/schema";
import { getSessionToken } from "@/lib/auth/session";
import { campaignDay } from "@/lib/campaigns/day-progress";
import { campaignClosed, isCancellableCampaign } from "@/lib/campaigns/cancellation";
import { refundIfCancelled } from "@/lib/staff/cancellation-refund";
import { formatCount, formatWhen } from "@/lib/format";
import { requireStaff, type StaffAccess } from "@/lib/staff/access";
import { readActivity } from "@/lib/staff/activity";
import {
  changeDeadline,
  changeTitle,
  isCovered,
  isFreeExtension,
  isOwnDateChange,
  shorterDates,
  whoActsNext,
} from "@/lib/staff/campaign-changes";
import { askedFor, dayRange, moneyFigure, plural, shortDay } from "@/lib/staff/format";
import { isIdle, jobLook, lastDrove } from "@/lib/staff/job-states";
import { NONE } from "@/lib/staff/none";
import { campaignActions, type CampaignAction } from "@/lib/staff/record-actions";
import { quotedGuarantee } from "@/lib/campaigns/guarantee";
import { newestFirst, reportKind } from "@/lib/campaigns/reports";
import { CampaignChangeSummary } from "../../approvals/campaign-change-summary";
import { offerJobAction, startJobAction } from "../../assignments/actions";
import { JobCancelDialog } from "../../assignments/job-cancel-dialog";
import { OfferFields } from "../../assignments/offer-fields";
import { readCampaign, readCampaignCommercial } from "../../entity-reads";
import { ReportDownloads, RerunReportForm } from "../../reports/report-actions";
import {
  cancelCampaignAction,
  decideCampaignAction,
  decideChangeAction,
  keepRunningAction,
  restartCampaignAction,
  startProductionAction,
} from "../actions";
import { invoiceBalance, issuedInvoice } from "@/lib/billing/invoice-balance";
import { ArtworkImage } from "../../compliance/auto-evidence";
import { readPayoutRules } from "../pay-terms-read";
import { DesignChangePanel } from "./design-change-panel";
import { GuaranteePanel } from "./guarantee-panel";
import { MoneyTab } from "./money/money-tab";
import { SEES } from "./money/parts";
import { backFallback } from "@/lib/staff/back-trail";
import {
  areaNames,
  DISTRICT_NAMES,
  DISTRICTS,
  districtOf,
  type District,
} from "@/lib/driver/usual-areas";

type Campaign = components["schemas"]["AdminCampaignRecordRead"];
type Job = components["schemas"]["CampaignAssignmentRead"];
type Api = ReturnType<typeof createApiClient>;

const readGuarantee = (api: Api, campaignId: string) =>
  api
    .GET("/api/v1/admin/campaigns/{campaign_id}/guarantee", {
      params: { path: { campaign_id: campaignId } },
    })
    .then(({ data }) => data)
    .catch(adminValueFailure);

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PAGE = 25;
const TABS = [
  { id: "overview", label: "Overview" },
  { id: "cars", label: "Cars" },
  { id: "artwork", label: "Artwork" },
  { id: "changes", label: "Changes" },
  { id: "reports", label: "Reports" },
  { id: "money", label: "Money" },
  { id: "activity", label: "Activity" },
] as const;
type Tab = (typeof TABS)[number]["id"];

const ARTWORK: Record<string, { label: string; tone?: ChipTone }> = {
  draft: { label: "Draft" },
  pending_review: { label: "In review", tone: "gold" },
  approved: { label: "Approved", tone: "quiet" },
  rejected: { label: "Changes asked", tone: "red" },
  archived: { label: "Archived" },
};

function chip(map: Record<string, { label: string; tone?: ChipTone }>, value: string) {
  const look = map[value] ?? { label: "Unknown" };
  return <Chip tone={look.tone}>{look.label}</Chip>;
}

function offsetOf(value: string | undefined) {
  const number = Math.floor(Number(value));
  return Number.isFinite(number) && number > 0 ? number : 0;
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ campaignId: string }>;
}): Promise<Metadata> {
  const { campaignId } = await params;
  if (!UUID.test(campaignId)) return { title: "Campaign" };
  try {
    const { data } = await readCampaign(campaignId);
    return { title: data?.name ?? "Campaign" };
  } catch (error) {
    adminValueFailure(error);
    return { title: "Campaign" };
  }
}

type Query = {
  tab?: string;
  offset?: string;
  find?: string;
  area?: string;
  /** An advertiser's cancellation request Operations opened this page from. */
  request?: string;
  /** Money tab: the invoice a list linked to, opened in its pop-up. */
  invoice?: string;
  /** Money tab: the payment Received linked to, marked at the top of Payments. */
  payment?: string;
  /** Cars tab: "all" lists every job; otherwise only current ones. */
  jobs?: string;
};

export default async function CampaignPage({
  params,
  searchParams,
}: {
  params: Promise<{ campaignId: string }>;
  searchParams: Promise<Query>;
}) {
  const access = await requireStaff();
  const { campaignId } = await params;
  const query = await searchParams;
  if (!UUID.test(campaignId)) notFound();
  const tab: Tab = TABS.find((item) => item.id === query.tab)?.id ?? "overview";
  const offset = offsetOf(query.offset);
  const root = `/admin/campaigns/${campaignId}`;
  const here = tab === "overview" ? root : `${root}?tab=${tab}`;
  const api = createApiClient(await getSessionToken());

  // This needs only the campaign's id, so it starts alongside the campaign read.
  const early = readCampaignCommercial(campaignId)
    .then(({ data }) => data)
    .catch(adminValueFailure);
  const campaign = await readCampaign(campaignId)
    .then(({ data }) => data)
    .catch((error: unknown) => {
      if (error instanceof ApiError && [404, 422].includes(error.status)) notFound();
      return adminValueFailure(error);
    });
  if (!campaign)
    return (
      <>
        <RecordHeader back={backFallback("campaign", access.departments)} title="Campaign" />
        <div className="staff-surface">
          <Unavailable what="this campaign" retryHref={here} />
        </div>
      </>
    );

  const [commercial, request] = await Promise.all([
    early,
    query.request && UUID.test(query.request)
      ? readCancellationRequest(api, query.request, campaignId)
      : isCancellableCampaign(campaign.status) &&
          (access.can("campaigns.cancel") || access.can("campaigns.operate"))
        ? findCancellationRequest(api, campaignId)
        : undefined,
  ]);
  const { primary, more } = campaignActions((cap) => access.can(cap), {
    status: campaign.status,
    productionReady: Boolean(commercial?.production_can_start),
    // The server's own offer rule (the one the offer write and "Offer a job" use).
    canMatch: campaign.offerable,
    restartAllowed:
      campaign.pause?.kind === "budget" && Boolean(commercial?.budget_check?.resume_allowed),
    cancellable: isCancellableCampaign(campaign.status),
    cancellationRequested: Boolean(request),
  });
  const asked = request
    ? `Asked by ${request.party_name} on ${shortDay(request.created_at)}`
    : undefined;
  const askedWords = request ? (
    <span className="staff-asked-words">
      {request.words === undefined ? "Couldn't load their reason." : `“${request.words}”`}
    </span>
  ) : null;

  const findHref = `${root}?tab=cars&find=1`;
  const finding = tab === "cars" && query.find === "1" && [primary, ...more].includes("find_cars");
  const dialogs: Record<
    Exclude<CampaignAction, "find_cars" | "keep_running">,
    Omit<MoreItem & { kind: "dialog" }, "kind">
  > &
    Partial<Record<"keep_running", Omit<MoreItem & { kind: "dialog" }, "kind">>> = {
    approve: {
      label: "Approve",
      title: "Approve this campaign?",
      confirmLabel: "Approve",
      action: decideCampaignAction,
      hidden: { campaign_id: campaignId, intent: "approve" },
    },
    ask_changes: {
      label: "Ask for changes",
      title: "Ask for changes",
      confirmLabel: "Send to advertiser",
      action: decideCampaignAction,
      hidden: { campaign_id: campaignId, intent: "reject" },
      children: (
        <DialogField label="What needs to change">
          <textarea name="reason" required maxLength={2000} />
        </DialogField>
      ),
    },
    start_production: {
      label: "Start production",
      title: "Start production?",
      description: "The wraps for this campaign are being made.",
      confirmLabel: "Start production",
      action: startProductionAction,
      hidden: {
        campaign_id: campaignId,
        waiver_id: commercial?.waiver?.id ?? "",
      },
    },
    restart: {
      label: "Resume",
      title: "Resume this campaign?",
      confirmLabel: "Resume",
      action: restartCampaignAction,
      hidden: { campaign_id: campaignId },
      children: (
        <DialogField label="Reason">
          <textarea name="reason" required maxLength={1000} />
        </DialogField>
      ),
    },
    cancel: {
      label: "Cancel campaign",
      title: `Cancel ${campaign.name}?`,
      description: (
        <div className="grid gap-3">
          {request ? (
            <p>
              {asked} {askedWords}
            </p>
          ) : null}
          <p>
            This can&apos;t be undone. All its jobs end, and drivers are paid for trips already
            driven. {refundIfCancelled(commercial)}
          </p>
        </div>
      ),
      confirmLabel: "Cancel campaign",
      dismissLabel: "Back",
      tone: "danger",
      action: cancelCampaignAction,
      hidden: { campaign_id: campaignId, client_request_id: crypto.randomUUID() },
      next: request ? root : undefined,
      children: (
        <DialogField label="Reason" hint="The advertiser doesn't see this.">
          <textarea name="reason" required maxLength={1000} />
        </DialogField>
      ),
    },
    ...(request
      ? {
          keep_running: {
            label: "Keep running",
            title: "Keep this campaign running?",
            description: (
              <div className="grid gap-3">
                <p>
                  {asked} {askedWords}
                </p>
                <p>They&apos;re told it&apos;s still running.</p>
              </div>
            ),
            confirmLabel: "Keep running",
            dismissLabel: "Back",
            action: keepRunningAction,
            hidden: {
              campaign_id: campaignId,
              complaint_id: request.id,
              client_request_id: crypto.randomUUID(),
            },
            next: root,
          },
        }
      : {}),
  };
  const primaryControl =
    // While Find cars is open, the button that opens it has nothing left to do.
    primary === "find_cars" ? (
      finding ? null : (
        <Link href={findHref} className="staff-btn staff-btn-primary">
          Find cars
        </Link>
      )
    ) : primary && dialogs[primary] ? (
      // A danger action (Cancel campaign) keeps its danger look even as the main step.
      <ActionDialog
        {...dialogs[primary]}
        variant={dialogs[primary].tone === "danger" ? "danger" : "primary"}
      />
    ) : null;
  // An open cancellation request has two answers, side by side: Cancel campaign and Keep running.
  const answers = primary === "cancel" && dialogs.keep_running;
  const moreItems: MoreItem[] = more.flatMap((action): MoreItem[] => {
    if (answers && action === "keep_running") return [];
    if (action === "find_cars")
      return finding ? [] : [{ kind: "link", label: "Find cars", href: findHref }];
    const dialog = dialogs[action];
    return dialog ? [{ kind: "dialog", ...dialog }] : [];
  });
  // Up to two other actions are named buttons; three or more go under More.
  const menu = moreItems.length >= 3;
  const status = CAMPAIGN_STATUS[campaign.status] ?? { label: "Unknown" };
  const stops = campaignStops(campaign);
  const state = <Chip tone={status.tone}>{pausedNote(campaign) ?? status.label}</Chip>;

  return (
    <>
      <RecordHeader
        back={backFallback("campaign", access.departments)}
        title={campaign.name}
        // The progress line already shows where it is; the chip is for states off that line,
        // and for a phone, where only the first tab has room for the line.
        status={
          !stops ? (
            state
          ) : tab === "overview" ? undefined : (
            <span className="sm:hidden">{state}</span>
          )
        }
        brief={tab !== "overview"}
        sub={
          <Link href={`/admin/companies/${campaign.organization.id}`} className="staff-link">
            {campaign.organization.name}
          </Link>
        }
        note={
          request ? (
            <div className="staff-request-note" role="note">
              <Chip tone="red">Cancellation request</Chip>
              <span>{asked}</span>
              {askedWords}
            </div>
          ) : undefined
        }
        primary={
          primaryControl || moreItems.length ? (
            <>
              {menu ? <MoreMenu items={moreItems} /> : <NamedActions items={moreItems} />}
              {answers ? <ActionDialog {...answers} variant="secondary" /> : null}
              {primaryControl}
            </>
          ) : undefined
        }
        tabs={
          <ViewTabs
            label="Campaign"
            items={TABS.map((item) => ({
              href: item.id === "overview" ? root : `${root}?tab=${item.id}`,
              label: item.label,
              active: item.id === tab,
            }))}
          />
        }
      >
        {stops ? <RouteLine label="Campaign progress" stops={stops} /> : null}
      </RecordHeader>
      {tab === "overview" ? (
        <Overview
          api={api}
          campaign={campaign}
          commercial={commercial}
          canOperate={access.can("campaigns.operate")}
        />
      ) : finding ? (
        <Matching api={api} campaign={campaign} area={districtOf(query.area)} offset={offset} />
      ) : tab === "cars" ? (
        <CarsTab
          api={api}
          campaign={campaign}
          access={access}
          offset={offset}
          here={here}
          all={query.jobs === "all"}
        />
      ) : tab === "artwork" ? (
        <ArtworkTab
          api={api}
          campaignId={campaignId}
          closed={Boolean(campaignClosed(campaign.status))}
          access={access}
          offset={offset}
          here={here}
        />
      ) : tab === "changes" ? (
        <ChangesTab
          api={api}
          campaign={campaign}
          guaranteed={Boolean(quotedGuarantee(commercial?.terms))}
          canDecide={access.can("campaigns.operate")}
          here={here}
        />
      ) : tab === "reports" ? (
        <ReportsTab
          api={api}
          campaign={campaign}
          offset={offset}
          here={here}
          staffId={access.can("campaigns.operate") ? access.me.user.id : undefined}
          canDownload={access.can("reports.download")}
        />
      ) : tab === "money" ? (
        <MoneyTab
          api={api}
          campaign={campaign}
          commercial={commercial}
          access={access}
          rules={() => readPayoutRules(campaignId)}
          invoiceId={query.invoice && UUID.test(query.invoice) ? query.invoice : undefined}
          paymentId={query.payment && UUID.test(query.payment) ? query.payment : undefined}
        />
      ) : (
        <section className="staff-surface" aria-label="Activity">
          <ActivityList
            page={await readActivity(api, "campaign", campaignId, offset).catch(adminValueFailure)}
            offset={offset}
            retryHref={here}
            hrefFor={(next) => `${root}?tab=activity&offset=${next}`}
          />
        </section>
      )}
    </>
  );
}

/** Why it is paused, in the few words the progress line has room for. */
const pausedNote = ({ status, pause }: Campaign) =>
  status !== "paused" ? undefined : pause?.kind === "budget" ? "Paused: out of budget" : "Paused";

function campaignStops(campaign: Campaign): Stop[] | undefined {
  const order = ["pending_review", "approved", "active", "finished"];
  const at = campaign.status === "paused" ? 2 : order.indexOf(campaign.status);
  if (at < 0) return undefined;
  return ["In review", "Approved", "Active", "Ended"].map((name, index) => ({
    name,
    state:
      index < at || (index === at && index === 3) ? "done" : index === at ? "current" : "later",
    note: index === 2 ? pausedNote(campaign) : undefined,
  }));
}

async function Overview({
  api,
  campaign,
  commercial,
  canOperate,
}: {
  canOperate: boolean;
  api: Api;
  campaign: Campaign;
  commercial: components["schemas"]["AdminCampaignCommercialRead"] | undefined;
}) {
  const waitingChanges = (status: "pending_admin" | "pending_funding") =>
    api
      .GET("/api/v1/admin/campaign-change-requests/pending", {
        params: { query: { campaign_id: campaign.id, status, limit: 100 } },
      })
      .then(({ data }) => data)
      .catch(adminValueFailure);
  const guaranteed = Boolean(quotedGuarantee(commercial?.terms));
  // Running jobs only, so it means nothing before the campaign runs or while it is paused.
  const active = campaign.status === "active";
  const [onJobs, deciding, funding, count] = await Promise.all([
    // Cars on running jobs: the same rule as the Overview's "of N cars on running jobs".
    active
      ? api
          .GET("/api/v1/admin/campaign-assignments", {
            params: { query: { campaign_id: campaign.id, scope: "running", limit: 1 } },
          })
          .then(({ data }) => data?.total)
          .catch(adminValueFailure)
      : undefined,
    waitingChanges("pending_admin"),
    waitingChanges("pending_funding"),
    guaranteed ? readGuarantee(api, campaign.id) : undefined,
  ]);
  const toDecide = deciding?.total;
  const outOfDate = funding?.items.filter((change) => change.out_of_date).length ?? 0;
  const toFund = (funding?.total ?? 0) - outOfDate;
  const day = campaignDay(campaign.start_at, campaign.end_at, campaign.status);
  const items: { label: string; value: ReactNode }[] = [
    {
      label: "Dates",
      value:
        campaign.start_at && campaign.end_at ? (
          <span className="grid">
            <span className="staff-num">{dayRange(campaign.start_at, campaign.end_at)}</span>
            {day ? <span className="staff-num text-muted text-sm">{day}</span> : null}
          </span>
        ) : undefined,
    },
    {
      label: "Budget",
      value: campaign.budget_amount ? (
        <span className="staff-num">{moneyFigure(campaign.budget_amount, campaign.currency)}</span>
      ) : undefined,
    },
    { label: "Cars asked for", value: askedFor(campaign.cars_wanted, campaign.guarantee_wanted) },
    ...(active
      ? [
          {
            label: "Cars on jobs",
            value:
              onJobs === undefined ? "Unavailable" : <span className="staff-num">{onJobs}</span>,
          },
        ]
      : []),
    // Before approval production isn't a step anyone waits for; once cancelled, only one that
    // had started is worth saying.
    ...(["approved", "active", "paused", "finished"].includes(campaign.status) ||
    (campaign.status === "cancelled" && (!commercial || commercial.production_start))
      ? [{ label: "Production", value: production(commercial, campaign.status === "cancelled") }]
      : []),
    ...(campaign.description?.trim()
      ? [{ label: "Description", value: campaign.description }]
      : []),
  ];
  const waiting = [
    toDecide ? `${plural(toDecide, "change waits", "changes wait")} for a decision` : "",
    toFund
      ? `${plural(toFund, "change waits", "changes wait")} for funding, needed ${changeDeadline({ campaign_end_at: campaign.end_at })}`
      : "",
    outOfDate
      ? `${plural(outOfDate, "change", "changes")} can no longer be applied and must be rejected`
      : "",
  ].filter(Boolean);
  return (
    <div className="grid gap-6">
      {/* Every recorded pause is a budget pause, said on the progress line; any other says why. */}
      {campaign.status === "paused" &&
      campaign.pause?.kind !== "budget" &&
      campaign.pause?.reason ? (
        <section className="staff-surface staff-note" aria-label="Paused">
          Paused: {campaign.pause.reason}
        </section>
      ) : null}
      <HeldUpNote commercial={commercial} />
      {waiting.length ? (
        // A decision is Operations'; funding is Finance's: a line each.
        <section className="staff-surface staff-note" aria-label="Changes waiting">
          <ul className="grid gap-1">
            {waiting.map((line) => (
              <li key={line}>
                <Link href={`/admin/campaigns/${campaign.id}?tab=changes`} className="staff-link">
                  {line}
                </Link>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      <section className="staff-surface" aria-label="Details">
        <Facts items={items} />
      </section>
      {guaranteed ? (
        <GuaranteePanel
          campaign={campaign}
          count={count}
          given={funding?.items.filter(isFreeExtension)}
          ownDateChange={[...(deciding?.items ?? []), ...(funding?.items ?? [])].find(
            isOwnDateChange,
          )}
          canGive={canOperate}
          retryHref={`/admin/campaigns/${campaign.id}`}
        />
      ) : null}
    </div>
  );
}

/** Where production stands, and what it waits for, a line each. */
function production(
  commercial: components["schemas"]["AdminCampaignCommercialRead"] | undefined,
  cancelled: boolean,
): ReactNode {
  if (!commercial) return "Unavailable";
  if (commercial.production_start) {
    const started = `Started ${shortDay(commercial.production_start.started_at) ?? ""}`.trim();
    return cancelled ? `${started}, then cancelled` : started;
  }
  if (Number(invoiceBalance(issuedInvoice(commercial))) > 0)
    return "Waiting for the advertiser's payment";
  const lines = [
    commercial.funding_approved ? "" : "Waiting for funding approval",
    commercial.printing_from ? `Can start after ${formatWhen(commercial.printing_from)}` : "",
  ].filter(Boolean);
  if (!lines.length) return "Not started";
  return (
    <span className="grid">
      {lines.map((line) => (
        <span key={line}>{line}</span>
      ))}
    </span>
  );
}

/** What an accepted job waits for before it can start. */
const waitsFor = (job: Job, read: components["schemas"]["AssignmentReadinessRead"] | undefined) =>
  read || job.held_up_by ? jobBlocker(read, job.held_up_by) : "Couldn't check if it can start";

async function CarsTab({
  api,
  campaign,
  access,
  offset,
  here,
  all,
}: {
  api: Api;
  campaign: Campaign;
  access: StaffAccess;
  offset: number;
  here: string;
  /** Every job ever offered; otherwise Current (offered, accepted or running), decided by the server. */
  all: boolean;
}) {
  const canJobs = access.can("assignments.manage");
  const canPhotos = access.can("installation.review");
  const canTrips = access.can("trip_checks.decide") || access.can("disputes.reply");
  // An approved campaign without Find cars, when what it lacks is Finance's part: any other
  // reason (artwork, a pause) shows on its own tab.
  const withoutTerms =
    canJobs && !campaign.offerable && ["approved", "active"].includes(campaign.status)
      ? readPayoutRules(campaign.id)
          .then(({ data }) => data && !data.items.some((rule) => rule.status === "active"))
          .catch(adminValueFailure)
      : undefined;
  const [noPayTerms, page, flags, photos] = await Promise.all([
    withoutTerms,
    api
      .GET("/api/v1/admin/campaign-assignments", {
        params: {
          query: {
            campaign_id: campaign.id,
            ...(all ? {} : { scope: "current" as const }),
            limit: PAGE,
            offset,
          },
        },
      })
      .then(({ data }) => data)
      .catch(adminValueFailure),
    api
      .GET("/api/v1/admin/fraud-flags", {
        params: { query: { campaign_id: campaign.id, status: "open", limit: 100 } },
      })
      .then(({ data }) => data?.items)
      .catch(adminValueFailure),
    canPhotos
      ? api
          .GET("/api/v1/admin/installation-evidence/pending", { params: { query: { limit: 100 } } })
          .then(({ data }) => data?.items)
          .catch(adminValueFailure)
      : undefined,
  ]);
  const flagsByJob = new Map<string, string[]>();
  for (const flag of flags ?? [])
    flagsByJob.set(flag.assignment_id, [...(flagsByJob.get(flag.assignment_id) ?? []), flag.id]);
  const photoFor = new Map((photos ?? []).map((item) => [item.assignment_id, item.id]));
  const now = new Date();
  const root = `/admin/campaigns/${campaign.id}`;
  // Start job is offered only when the server says the job can start now; otherwise the
  // row says what it waits for, so the refusal is never met by pressing the button.
  const accepted = canJobs
    ? (page?.items ?? []).filter((job) => job.status === "accepted" && !job.fitting?.fit_by)
    : [];
  const readiness = new Map(
    await Promise.all(
      accepted.map(async (job) => {
        const read =
          job.readiness ??
          (await api
            .GET("/api/v1/admin/campaign-assignments/{assignment_id}/readiness", {
              params: { path: { assignment_id: job.id } },
            })
            .then(({ data }) => data)
            .catch(adminValueFailure));
        return [job.id, read] as const;
      }),
    ),
  );

  const columns: Column<Job>[] = [
    {
      key: "driver",
      header: "Driver",
      cell: (job) => (
        <Link href={`/admin/drivers/${job.driver_profile_id}?tab=jobs`} className="staff-row-link">
          {job.driver_profile?.full_name ?? "Driver"}
        </Link>
      ),
    },
    { key: "car", header: "Car", cell: (job) => job.vehicle?.plate_number ?? NONE },
    {
      key: "status",
      header: "Job",
      phone: "amount",
      cell: (job) => {
        const look = jobLook(job, campaign.status);
        return (
          <span className="staff-chips">
            <Chip tone={look.tone}>{look.label}</Chip>
            <NewDesignMark fitting={job.fitting} />
          </span>
        );
      },
      // Why a job waits stands here, so the Action column holds only buttons.
      notes: (job) => [
        tripsStoppedBy(job),
        isIdle(job) ? lastDrove(job, now) : null,
        ...(job.fitting?.fit_by
          ? fittingLines(job.fitting, job.held_up_by)
          : [
              canJobs && job.status === "accepted" && !readiness.get(job.id)?.ready
                ? waitsFor(job, readiness.get(job.id))
                : null,
            ]),
        ...earlyEndLines(job),
        newDesignNote(job.fitting),
      ],
    },
    // Only when some car on this page has a trip under review.
    ...((page?.items ?? []).some((job) => flagsByJob.has(job.id))
      ? [
          {
            key: "trips",
            header: "Trips under review",
            align: "end" as const,
            cell: (job: Job) => {
              const open = flagsByJob.get(job.id) ?? [];
              if (!open.length) return NONE;
              return canTrips && open.length === 1 ? (
                <Link href={`/admin/compliance/trips/${open[0]}`} className="staff-link staff-num">
                  1
                </Link>
              ) : (
                <span className="staff-num">{open.length}</span>
              );
            },
          },
        ]
      : []),
    ...(canJobs || canPhotos
      ? [
          {
            key: "actions",
            header: "Action",
            align: "end" as const,
            cell: (job: Job) => {
              const photo = photoFor.get(job.id);
              // An empty cell lets the phone card drop the Actions label.
              if (!photo && !(canJobs && ["offered", "accepted", "active"].includes(job.status)))
                return null;
              return (
                <span className="flex flex-wrap justify-end gap-3">
                  {photo ? (
                    <Link
                      href={`/admin/compliance/installations/${photo}?job=${job.id}`}
                      className="staff-link"
                    >
                      Review photos
                    </Link>
                  ) : null}
                  {canJobs && job.status === "accepted" && readiness.get(job.id)?.ready ? (
                    <ActionDialog
                      label="Start job"
                      variant="link"
                      title={`Start ${job.driver_profile?.full_name ?? "this"}'s job?`}
                      confirmLabel="Start job"
                      action={startJobAction}
                      hidden={{ assignment_id: job.id }}
                    />
                  ) : null}
                  {canJobs && ["offered", "accepted", "active"].includes(job.status) ? (
                    <JobCancelDialog
                      job={{
                        id: job.id,
                        status: job.status,
                        driver: job.driver_profile?.full_name,
                        plate: job.vehicle?.plate_number,
                      }}
                    />
                  ) : null}
                </span>
              );
            },
          },
        ]
      : []),
  ];

  return (
    <div>
      <FilterChips
        label="Which cars"
        items={[
          { href: `${root}?tab=cars`, label: "Current", active: !all },
          { href: `${root}?tab=cars&jobs=all`, label: "All", active: all },
        ]}
      />
      {canPhotos && !photos ? (
        <div className="staff-surface mb-6">
          <Unavailable what="photos to review" retryHref={here} />
        </div>
      ) : null}
      {page && !flags ? (
        <div className="staff-surface mb-6">
          <Unavailable what="trip reviews" retryHref={here} />
        </div>
      ) : null}
      <section className="staff-surface" aria-label="Cars">
        {!page ? (
          <Unavailable what="cars" retryHref={here} />
        ) : (
          <>
            <DataTable
              caption="Cars on this campaign"
              rows={page.items}
              rowKey={(job) => job.id}
              columns={columns}
              stack="rows"
              empty={
                <div className="staff-state">
                  <p>{all ? "No cars yet." : "No cars offered, accepted or running."}</p>
                  {noPayTerms ? <p>You can find cars once Finance sets the pay terms.</p> : null}
                </div>
              }
            />
            <ListFoot
              total={page.total}
              limit={PAGE}
              offset={offset}
              hrefFor={(next) => `${root}?tab=cars${all ? "&jobs=all" : ""}&offset=${next}`}
            />
          </>
        )}
      </section>
    </div>
  );
}

async function Matching({
  api,
  campaign,
  area,
  offset,
}: {
  api: Api;
  campaign: Campaign;
  area?: District;
  offset: number;
}) {
  const page = await api
    .GET("/api/v1/admin/campaign-assignments/recommendations", {
      params: { query: { campaign_id: campaign.id, area, limit: PAGE, offset } },
    })
    .then(({ data }) => data)
    .catch(adminValueFailure);
  const root = `/admin/campaigns/${campaign.id}`;
  const href = (next: number) => {
    const query = new URLSearchParams({ tab: "cars", find: "1" });
    if (area) query.set("area", area);
    if (next) query.set("offset", String(next));
    return `${root}?${query}`;
  };
  return (
    <section className="staff-surface" aria-labelledby="find-cars">
      <div className="staff-panel-head">
        <h2 id="find-cars">Find cars</h2>
        <Link href={`${root}?tab=cars`} className="staff-link">
          Close
        </Link>
      </div>
      <div className="px-4 pt-4 sm:px-6">
        <TableToolbar
          label="Find cars"
          autoApply
          hidden={{ tab: "cars", find: "1" }}
          filters={[
            {
              name: "area",
              label: "Usually drives in",
              value: area,
              options: [
                { value: "", label: "Any area" },
                ...DISTRICTS.map((district) => ({
                  value: district,
                  label: DISTRICT_NAMES[district],
                })),
              ],
            },
          ]}
        />
      </div>
      <p className="staff-sub mt-0 px-4 pb-2 sm:px-6">
        Cars that already had an offer or a job here aren&apos;t listed.
      </p>
      {!page ? (
        <Unavailable what="cars to offer" retryHref={href(offset)} />
      ) : (
        <>
          <DataTable
            caption="Drivers and cars to offer"
            stack="rows"
            rows={page.items}
            rowKey={(candidate) => candidate.fingerprint}
            empty={<Empty>No available drivers{area ? ` for ${DISTRICT_NAMES[area]}` : ""}.</Empty>}
            columns={[
              {
                key: "driver",
                header: "Driver",
                cell: (candidate) => (
                  <Link
                    href={`/admin/drivers/${candidate.driver_profile_id}`}
                    className="staff-row-link"
                  >
                    {candidate.driver_name}
                  </Link>
                ),
              },
              {
                key: "car",
                header: "Car",
                cell: (candidate) => candidate.vehicle_plate_number,
                notes: (candidate) => [
                  [candidate.vehicle_make, candidate.vehicle_model].filter(Boolean).join(" "),
                ],
              },
              {
                key: "areas",
                header: "Usual areas",
                cell: (candidate) =>
                  areaNames(
                    candidate.near_areas.length ? candidate.near_areas : candidate.usual_areas,
                  ),
                notes: (candidate) => [candidate.near_areas.length ? "Near this campaign" : null],
              },
              {
                key: "jobs",
                header: "Jobs now",
                align: "end",
                cell: (candidate) => (
                  <span className="staff-num">
                    {candidate.components.driver_load}
                    <span className="sm:hidden">
                      {candidate.components.driver_load === 1 ? " job now" : " jobs now"}
                    </span>
                  </span>
                ),
              },
              {
                key: "action",
                header: "Action",
                align: "end",
                cell: (candidate) => (
                  <ActionDialog
                    label="Offer a job"
                    variant="link"
                    title={`Offer ${candidate.driver_name} a job`}
                    confirmLabel="Send offer"
                    action={offerJobAction}
                    hidden={{
                      campaign_id: campaign.id,
                      driver_profile_id: candidate.driver_profile_id,
                      vehicle_id: candidate.vehicle_id,
                      name: candidate.driver_name,
                      recommendation_vehicle_type: candidate.vehicle_type,
                      recommendation_matching_version: candidate.matching_version,
                      recommendation_fingerprint: candidate.fingerprint,
                    }}
                  >
                    <OfferFields campaignId={campaign.id} />
                  </ActionDialog>
                ),
              },
            ]}
          />
          <ListFoot total={page.total} limit={PAGE} offset={offset} hrefFor={href} />
        </>
      )}
    </section>
  );
}

async function ArtworkTab({
  api,
  campaignId,
  closed,
  access,
  offset,
  here,
}: {
  api: Api;
  campaignId: string;
  /** Cancelled or ended: artwork still waiting is no longer for review. */
  closed: boolean;
  access: StaffAccess;
  offset: number;
  here: string;
}) {
  const [page, designs] = await Promise.all([
    api
      .GET("/api/v1/admin/campaigns/{campaign_id}/creatives", {
        params: { path: { campaign_id: campaignId }, query: { limit: PAGE, offset } },
      })
      .then(({ data }) => data)
      .catch(adminValueFailure),
    api
      .GET("/api/v1/admin/campaigns/{campaign_id}/design-changes", {
        params: { path: { campaign_id: campaignId } },
      })
      .then(({ data }) => data?.items)
      .catch(adminValueFailure),
  ]);
  if (!page || !designs)
    return (
      <div className="staff-surface">
        <Unavailable what="the artwork" retryHref={here} />
      </div>
    );
  if (!page.items.length)
    return (
      <section className="staff-surface">
        <Empty>No artwork yet.</Empty>
      </section>
    );
  const canReview = access.can("artwork.review");
  const newDesigns = new Set(designs.map((change) => change.creative_id));
  const nameOf = (id: string) => page.items.find((creative) => creative.id === id)?.name;
  return (
    <div className="grid gap-6">
      {designs[0] ? (
        <DesignChangePanel
          change={designs[0]}
          design={nameOf(designs[0].creative_id)}
          replaces={nameOf(designs[0].replaces_creative_id)}
          closed={closed}
          canOperate={access.can("campaigns.operate")}
        />
      ) : null}
      <ul className="staff-artwork-grid" aria-label="Artwork">
        {page.items.map((creative) => (
          <li key={creative.id} className="staff-surface">
            {creative.stored_file_id && creative.scan_status === "clean" ? (
              <ArtworkImage fileId={creative.stored_file_id} name={creative.name} />
            ) : null}
            <div className="staff-artwork-foot">
              <div className="min-w-0">
                <p className="font-semibold break-words">{creative.name}</p>
                <p className="staff-sub">
                  {newDesigns.has(creative.id)
                    ? "QR scans count under the design it replaces."
                    : `QR scans: ${formatCount(creative.qr_scans)}`}
                </p>
              </div>
              {creative.status === "pending_review" && closed ? null : canReview &&
                creative.status === "pending_review" ? (
                <Link
                  href={`/admin/compliance/artwork/${creative.id}?campaign=${campaignId}`}
                  className="staff-btn staff-btn-secondary"
                >
                  Review
                </Link>
              ) : (
                chip(ARTWORK, creative.status)
              )}
            </div>
          </li>
        ))}
      </ul>
      <Pagination
        total={page.total}
        limit={PAGE}
        offset={offset}
        hrefFor={(next) => `/admin/campaigns/${campaignId}?tab=artwork&offset=${next}`}
      />
    </div>
  );
}

async function ChangesTab({
  api,
  campaign,
  guaranteed,
  canDecide,
  here,
}: {
  api: Api;
  campaign: Campaign;
  guaranteed: boolean;
  canDecide: boolean;
  here: string;
}) {
  // Past decisions on changes have no list of their own yet; the campaign's own approval is in
  // Activity, so this tab shows only the changes waiting and those the campaign's end left.
  const changes = await api
    .GET("/api/v1/admin/campaign-change-requests/pending", {
      params: { query: { campaign_id: campaign.id, limit: 25 } },
    })
    .then(({ data }) => data?.items.filter((change) => change.campaign_id === campaign.id))
    .catch(adminValueFailure);
  // Shorter dates leave less time to make up what a guarantee still misses.
  const shortens = (change: components["schemas"]["CampaignChangeRead"]) =>
    guaranteed &&
    !change.campaign_ended_first &&
    !change.out_of_date &&
    Boolean(shorterDates(change));
  const count = changes?.some(shortens) ? await readGuarantee(api, campaign.id) : undefined;
  const own = changes?.find(isOwnDateChange);
  return (
    <div className="grid gap-6">
      {!changes ? (
        <div className="staff-surface">
          <Unavailable what="changes" retryHref={here} />
        </div>
      ) : !changes.length ? (
        <section className="staff-surface">
          <Empty>No change requests waiting.</Empty>
        </section>
      ) : (
        changes.map((change) => {
          const funding = change.status === "pending_funding";
          const behind = isFreeExtension(change) ? own : undefined;
          const decide = (intent: "approve" | "reject", label: string) => (
            <ActionDialog
              label={label}
              variant={intent === "approve" ? "primary" : "secondary"}
              title={funding && intent === "approve" ? "Apply this change now?" : `${label}?`}
              confirmLabel={label}
              tone={intent === "reject" ? "danger" : "primary"}
              action={decideChangeAction}
              hidden={{ request_id: change.id, campaign_id: campaign.id, intent }}
            >
              <DialogField
                label="Reason"
                hint={isFreeExtension(change) ? "The company doesn't see this." : SEES}
              >
                <textarea
                  name="reason"
                  required
                  maxLength={1000}
                  defaultValue={funding && intent === "approve" ? (change.review_reason ?? "") : ""}
                />
              </DialogField>
            </ActionDialog>
          );
          return (
            <Panel
              key={change.id}
              id={`change-${change.id}`}
              title={changeTitle(change)}
              action={
                change.campaign_ended_first ? (
                  <Chip>Not applied</Chip>
                ) : change.out_of_date ? (
                  <Chip>Out of date</Chip>
                ) : funding ? (
                  <Chip tone="gold">Waiting for funding</Chip>
                ) : undefined
              }
            >
              {change.campaign_ended_first ? (
                <p className="staff-note">
                  The campaign ended before this change could be applied.
                </p>
              ) : change.out_of_date ? (
                <p className="staff-note">
                  {isFreeExtension(change)
                    ? "The campaign's dates changed, so this can no longer be applied."
                    : "The campaign has changed, so this can no longer be applied."}{" "}
                  {!canDecide
                    ? "Operations must reject it."
                    : isFreeExtension(change)
                      ? "Reject it, then give extra time again on the Overview tab."
                      : "Reject it so the advertiser can send a new one."}
                </p>
              ) : funding ? (
                <p className="staff-note">
                  {behind
                    ? `The advertiser's own change of dates goes first: ${whoActsNext(behind)}. After that, this must be applied`
                    : isCovered(change)
                      ? "The driver pay limit covers this now. Operations must apply it"
                      : whoActsNext(change)}{" "}
                  {changeDeadline(change)}. After that this change can&apos;t be applied.
                </p>
              ) : null}
              <CampaignChangeSummary
                change={change}
                currency={campaign.currency}
                count={shortens(change) ? count : undefined}
              />
              {shortens(change) && !count ? (
                <Unavailable what="the guarantee" retryHref={here} />
              ) : null}
              {canDecide && !change.campaign_ended_first ? (
                <div className="flex flex-wrap justify-end gap-2 px-4 pb-4 sm:px-6">
                  {/* The server takes a rejection while the change waits for funding too. */}
                  {decide("reject", "Reject change")}
                  {change.out_of_date || behind || (funding && !isCovered(change))
                    ? null
                    : decide("approve", funding ? "Apply now funding is in" : "Approve change")}
                </div>
              ) : null}
            </Panel>
          );
        })
      )}
    </div>
  );
}

async function ReportsTab({
  api,
  campaign,
  offset,
  here,
  staffId,
  canDownload,
}: {
  api: Api;
  campaign: Campaign;
  offset: number;
  here: string;
  staffId?: string;
  canDownload: boolean;
}) {
  const page = await api
    .GET("/api/v1/admin/reports", {
      params: { query: { campaign_id: campaign.id, limit: PAGE, offset } },
    })
    .then(({ data }) => data)
    .catch(adminValueFailure);
  return (
    <section aria-label="Reports">
      {/* A list that couldn't be read hides no action: the server decides what is due. */}
      {staffId && (page?.total || reportDue(campaign)) ? (
        <RerunReportForm
          key={staffId}
          campaignId={campaign.id}
          staffId={staffId}
          first={page?.total === 0}
        />
      ) : null}
      <div className="staff-surface">
        {!page ? (
          <Unavailable what="reports" retryHref={here} />
        ) : (
          <>
            <DataTable
              caption="Reports"
              rows={newestFirst(page.items)}
              rowKey={(report) => report.id}
              stack="rows"
              empty={<Empty>No reports yet.</Empty>}
              columns={[
                {
                  key: "period",
                  header: "Period",
                  cell: (report) => (
                    <span className="staff-num">
                      {dayRange(report.start_date, report.end_date)}
                    </span>
                  ),
                },
                {
                  key: "kind",
                  header: "Report",
                  cell: (report) => reportKind(report),
                },
                // Shown only when they tell rows apart: a re-run, or a report not ready.
                ...(page.items.some((report) => report.version > 1)
                  ? [
                      {
                        key: "version",
                        header: "Version",
                        align: "end" as const,
                        cell: (report: (typeof page.items)[number]) => (
                          <span className="staff-num">
                            <span className="sm:hidden">Version </span>
                            {report.version}
                          </span>
                        ),
                      },
                    ]
                  : []),
                ...(page.items.some((report) => report.status !== "ready")
                  ? [
                      {
                        key: "status",
                        header: "Status",
                        phone: "amount" as const,
                        cell: (report: (typeof page.items)[number]) =>
                          report.status === "ready" ? (
                            <Chip tone="quiet">Ready</Chip>
                          ) : report.status === "queued" ? (
                            <Chip tone="gold">Preparing</Chip>
                          ) : (
                            <Chip tone="red">Failed</Chip>
                          ),
                      },
                    ]
                  : []),
                ...(canDownload
                  ? [
                      {
                        key: "download",
                        header: "Download",
                        align: "end" as const,
                        cell: (report: (typeof page.items)[number]) =>
                          report.status === "ready" ? (
                            <ReportDownloads reportId={report.id} legacy={report.legacy} />
                          ) : null,
                      },
                    ]
                  : []),
              ]}
            />
            <ListFoot
              total={page.total}
              limit={PAGE}
              offset={offset}
              hrefFor={(next) => `/admin/campaigns/${campaign.id}?tab=reports&offset=${next}`}
            />
          </>
        )}
      </div>
    </section>
  );
}

/**
 * A week after the campaign starts, or at its end if sooner, the server has a report to make. A
 * cancelled one ends when it stopped, a day this page doesn't read, so it may be due once started.
 */
function reportDue({ status, start_at, end_at }: Campaign, now = Date.now()): boolean {
  if (!start_at || !end_at || !["active", "paused", "finished", "cancelled"].includes(status))
    return false;
  if (status === "cancelled") return now >= Date.parse(start_at);
  return now >= Math.min(Date.parse(start_at) + 7 * 86_400_000, Date.parse(end_at));
}

type CancellationRequest = {
  id: string;
  party_name: string;
  created_at: string;
  /** The company's reason, its first message; missing when the conversation couldn't be read. */
  words?: string;
};

/**
 * The cancellation request the page was opened from, when it is this campaign's and still
 * Operations' to decide. Anything else opens the campaign as usual.
 */
async function readCancellationRequest(
  api: Api,
  complaintId: string,
  campaignId: string,
): Promise<CancellationRequest | undefined> {
  const request = await api
    .GET("/api/v1/admin/complaints/{complaint_id}", {
      params: { path: { complaint_id: complaintId } },
    })
    .then(({ data }) => data)
    .catch(adminValueFailure);
  return request?.id === complaintId &&
    request.category === "campaign_cancellation" &&
    request.campaign_id === campaignId &&
    request.with_operations
    ? {
        ...request,
        words: request.messages.find((message) => message.author_side === "complainant")?.body,
      }
    : undefined;
}

/** The oldest cancellation request Operations holds for this campaign, however the page was opened. */
async function findCancellationRequest(
  api: Api,
  campaignId: string,
): Promise<CancellationRequest | undefined> {
  const page = await api
    .GET("/api/v1/admin/complaints", {
      params: {
        query: { queue: "with_operations", campaign_id: campaignId, oldest_first: true, limit: 1 },
      },
    })
    .then(({ data }) => data)
    .catch(adminValueFailure);
  const request = page?.items[0];
  if (
    request?.category !== "campaign_cancellation" ||
    request.campaign_id !== campaignId ||
    !request.with_operations
  )
    return undefined;
  // The list has no messages, so the request is read by its own id for the company's reason.
  return (await readCancellationRequest(api, request.id, campaignId)) ?? request;
}
