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
import { DataTable, type Column } from "@/components/staff/data-table";
import { NewDesignMark } from "@/components/staff/new-design-mark";
import { RecordHeader } from "@/components/staff/record-header";
import { NamedActions } from "@/lib/staff/named-actions";
import { Facts, Panel } from "@/components/staff/review-layout";
import { RouteLine, type Stop } from "@/components/staff/route-line";
import { Empty, Unavailable } from "@/components/staff/states";
import { Pagination } from "@/components/ui/pagination";
import { FilterChips, ViewTabs } from "@/components/ui/tabs";
import { earlyEndLine } from "@/lib/assignments/job-end";
import { TripsStoppedNote } from "@/components/staff/trips-stopped";
import {
  fittingStatus,
  jobBlocker,
  TRIP_STOPS,
  TRIPS_STOPPED,
} from "@/lib/assignments/start-message";
import { adminValueFailure } from "@/lib/api/admin-read";
import { createApiClient } from "@/lib/api/client";
import { ApiError } from "@/lib/api/errors";
import type { components } from "@/lib/api/schema";
import { getSessionToken } from "@/lib/auth/session";
import { campaignDay } from "@/lib/campaigns/day-progress";
import { campaignClosed, isCancellableCampaign } from "@/lib/campaigns/cancellation";
import { formatCount, formatDateRange, formatDateTime } from "@/lib/format";
import { requireStaff, type StaffAccess } from "@/lib/staff/access";
import { readActivity } from "@/lib/staff/activity";
import {
  changeDeadline,
  isCovered,
  isFreeExtension,
  isOwnDateChange,
  shorterDates,
  whoActsNext,
} from "@/lib/staff/campaign-changes";
import { companyLine, moneyFigure, plural, shortDay } from "@/lib/staff/format";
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
  { id: "results", label: "Results" },
  { id: "money", label: "Money" },
  { id: "activity", label: "Activity" },
] as const;
type Tab = (typeof TABS)[number]["id"];

const JOB: Record<string, { label: string; tone?: ChipTone }> = {
  offered: { label: "Offered", tone: "gold" },
  accepted: { label: "Accepted", tone: "gold" },
  active: { label: "Running", tone: "green" },
  declined: { label: "Declined" },
  expired: { label: "Expired" },
  cancelled: { label: "Cancelled" },
  finished: { label: "Ended" },
};
const ARTWORK: Record<string, { label: string; tone?: ChipTone }> = {
  draft: { label: "Draft" },
  pending_review: { label: "In review", tone: "gold" },
  approved: { label: "Approved", tone: "green" },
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
  if (!campaign) return <Unavailable retryHref={here} />;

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

  const findHref = `${root}?tab=cars&find=1`;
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
      description: asked,
      confirmLabel: "Cancel campaign",
      dismissLabel: "Back",
      tone: "danger",
      action: cancelCampaignAction,
      hidden: { campaign_id: campaignId, client_request_id: crypto.randomUUID() },
      next: request ? root : undefined,
      children: (
        <DialogField label="Reason">
          <textarea name="reason" required maxLength={1000} />
        </DialogField>
      ),
    },
    ...(request
      ? {
          keep_running: {
            label: "Keep running",
            title: "Keep this campaign running?",
            description: `${asked}. They’re told it’s still running.`,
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
    primary === "find_cars" ? (
      <Link href={findHref} className="staff-btn staff-btn-primary">
        Find cars
      </Link>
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
    if (action === "find_cars") return [{ kind: "link", label: "Find cars", href: findHref }];
    const dialog = dialogs[action];
    return dialog ? [{ kind: "dialog", ...dialog }] : [];
  });
  // Up to two other actions are named buttons; three or more go under More.
  const menu = moreItems.length >= 3;
  const status = CAMPAIGN_STATUS[campaign.status] ?? { label: "Unknown" };
  const stops = campaignStops(campaign);
  const stageAt = stops?.findIndex((stop) => stop.state === "current") ?? -1;
  const stage = stops
    ? {
        ...stops[stageAt < 0 ? stops.length - 1 : stageAt]!,
        index: stageAt < 0 ? stops.length - 1 : stageAt,
      }
    : undefined;
  const company = (
    <Link href={`/admin/companies/${campaign.organization.id}`} className="staff-link">
      {campaign.organization.name}
    </Link>
  );

  return (
    <>
      <RecordHeader
        back={backFallback("campaign", access.departments)}
        title={campaign.name}
        // The progress line already shows where it is; the chip is for states off that line.
        status={stops ? undefined : <Chip tone={status.tone}>{status.label}</Chip>}
        sub={companyLine(campaign.name, campaign.organization.name) ? company : undefined}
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
            fit
            label="Campaign"
            items={TABS.map((item) => ({
              href: item.id === "overview" ? root : `${root}?tab=${item.id}`,
              label: item.label,
              active: item.id === tab,
            }))}
          />
        }
      >
        {stops && stage ? (
          <>
            <RouteLine label="Campaign progress" stops={stops} />
            {/* A phone names only the current stop on the line: the stage in words as well. */}
            <p className="staff-sub mt-2 sm:hidden" aria-hidden="true">
              Stage {stage.index + 1} of {stops.length}: {stage.name}
              {stage.note ? <> · {stage.note}</> : null}
            </p>
          </>
        ) : null}
      </RecordHeader>
      {request ? (
        <p className="staff-request-note" role="note">
          <Chip tone="red">Cancellation request</Chip>
          <span>{asked}</span>
        </p>
      ) : null}
      {tab === "overview" ? (
        <Overview
          api={api}
          campaign={campaign}
          commercial={commercial}
          company={company}
          canOperate={access.can("campaigns.operate")}
        />
      ) : tab === "cars" ? (
        <CarsTab
          api={api}
          campaign={campaign}
          access={access}
          offset={offset}
          here={here}
          find={query.find === "1" && [primary, ...more].includes("find_cars")}
          area={districtOf(query.area)}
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
      ) : tab === "results" ? (
        <ResultsTab
          api={api}
          campaignId={campaignId}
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

function campaignStops(campaign: Campaign): Stop[] | undefined {
  const order = ["pending_review", "approved", "active", "finished"];
  const at = campaign.status === "paused" ? 2 : order.indexOf(campaign.status);
  if (at < 0) return undefined;
  return ["In review", "Approved", "Active", "Ended"].map((name, index) => ({
    name,
    state:
      index < at || (index === at && index === 3) ? "done" : index === at ? "current" : "later",
    note: index === 2 && campaign.status === "paused" ? "Paused" : undefined,
  }));
}

async function Overview({
  api,
  campaign,
  commercial,
  company,
  canOperate,
}: {
  company: ReactNode;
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
  const [onJobs, deciding, funding, count] = await Promise.all([
    // Cars on running jobs: the same rule as the Overview's "of N cars on running jobs".
    api
      .GET("/api/v1/admin/campaign-assignments", {
        params: { query: { campaign_id: campaign.id, scope: "running", limit: 1 } },
      })
      .then(({ data }) => data?.total)
      .catch(adminValueFailure),
    waitingChanges("pending_admin"),
    waitingChanges("pending_funding"),
    guaranteed ? readGuarantee(api, campaign.id) : undefined,
  ]);
  const toDecide = deciding?.total;
  const outOfDate = funding?.items.filter((change) => change.out_of_date).length ?? 0;
  const toFund = (funding?.total ?? 0) - outOfDate;
  const day = campaignDay(campaign.start_at, campaign.end_at, campaign.status);
  const items: { label: string; value: ReactNode }[] = [
    // The header leaves the company out when the campaign's name already starts with it.
    ...(companyLine(campaign.name, campaign.organization.name)
      ? []
      : [{ label: "Company", value: company }]),
    {
      label: "Dates",
      value:
        campaign.start_at && campaign.end_at ? (
          <span className="grid">
            <span className="staff-num">{formatDateRange(campaign.start_at, campaign.end_at)}</span>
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
    {
      label: "Cars on jobs",
      value: onJobs === undefined ? "Unavailable" : <span className="staff-num">{onJobs}</span>,
    },
    {
      label: "Production",
      value: !commercial
        ? "Unavailable"
        : campaign.status === "cancelled"
          ? "Cancelled"
          : commercial.production_start
            ? `Started ${shortDay(commercial.production_start.started_at) ?? ""}`.trim()
            : Number(invoiceBalance(issuedInvoice(commercial))) > 0
              ? "Waiting for the advertiser's payment"
              : [
                  commercial.funding_approved ? undefined : "Waiting for funding approval",
                  commercial.printing_from
                    ? `Can start after ${formatDateTime(commercial.printing_from)}`
                    : undefined,
                ]
                  .filter(Boolean)
                  .join(" · ") || "Not started",
    },
  ];
  return (
    <div className="staff-cols">
      <div className="grid gap-6">
        {campaign.status === "paused" ? (
          <section className="staff-surface staff-note" aria-label="Paused">
            {/* Every recorded pause is a budget pause; any other says what the server recorded. */}
            <strong>
              {campaign.pause?.kind === "budget" ? "Paused: out of budget" : "Paused"}
            </strong>
            {campaign.pause?.kind !== "budget" && campaign.pause?.reason
              ? ` · ${campaign.pause.reason}`
              : null}
          </section>
        ) : null}
        <TripsStoppedNote stop={commercial?.trips_stopped_by} />
        {toDecide || toFund || outOfDate ? (
          // A decision is Operations'; funding is Finance's: counted apart.
          <section className="staff-surface staff-note">
            <Link href={`/admin/campaigns/${campaign.id}?tab=changes`} className="staff-link">
              {[
                toDecide
                  ? `${plural(toDecide, "change waits", "changes wait")} for a decision`
                  : "",
                toFund
                  ? `${toFund} ${toFund === 1 ? "waits" : "wait"} for funding, needed ${changeDeadline({ campaign_end_at: campaign.end_at })}`
                  : "",
                outOfDate
                  ? `${plural(outOfDate, "change", "changes")} can no longer be applied and must be rejected`
                  : "",
              ]
                .filter(Boolean)
                .join(" · ")}
            </Link>
          </section>
        ) : null}
        <Panel title="Details">
          <Facts items={items} />
        </Panel>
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
      <Panel title="Description">
        <p className="staff-note">{campaign.description || "—"}</p>
      </Panel>
    </div>
  );
}

async function CarsTab({
  api,
  campaign,
  access,
  offset,
  here,
  find,
  area,
  all,
}: {
  api: Api;
  campaign: Campaign;
  access: StaffAccess;
  offset: number;
  here: string;
  find: boolean;
  area?: District;
  /** Every job ever offered; otherwise Current (offered, accepted or running), decided by the server. */
  all: boolean;
}) {
  const canJobs = access.can("assignments.manage");
  const canPhotos = access.can("installation.review");
  const canTrips = access.can("trip_checks.decide") || access.can("disputes.reply");
  const [page, flags, photos] = await Promise.all([
    api
      .GET("/api/v1/admin/campaign-assignments", {
        // While Find cars is open, the page number belongs to its list.
        params: {
          query: {
            campaign_id: campaign.id,
            ...(all ? {} : { scope: "current" as const }),
            limit: PAGE,
            offset: find ? 0 : offset,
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
    { key: "car", header: "Car", cell: (job) => job.vehicle?.plate_number ?? "—" },
    {
      key: "status",
      header: "Job",
      cell: (job) => {
        const quiet = job.activity_flags?.some(
          (flag) => flag.flag_type === "inactivity" && flag.status === "open",
        );
        const early = earlyEndLine(job);
        const newDesign = <NewDesignMark fitting={job.fitting} />;
        // A running job on a paused campaign reads Campaign paused (D187), not Running.
        if (job.status === "active" && campaign.status === "paused")
          return (
            <>
              <Chip tone="gold">Campaign paused</Chip>
              {newDesign}
              {quiet ? <span className="staff-sub">Not driving 7+ days</span> : null}
              {early ? <span className="staff-sub">{early}</span> : null}
            </>
          );
        return (
          <>
            <span className="flex flex-wrap gap-1.5">
              {job.trips_stopped_by ? (
                <Chip tone="red">{TRIPS_STOPPED}</Chip>
              ) : (
                chip(JOB, job.status)
              )}
              {quiet ? <Chip tone="red">Not driving 7+ days</Chip> : null}
              {newDesign}
            </span>
            {job.trips_stopped_by ? (
              <span className="staff-sub">{TRIP_STOPS[job.trips_stopped_by]}</span>
            ) : null}
            {early ? <span className="staff-sub">{early}</span> : null}
          </>
        );
      },
    },
    // Only when some car on this page has a trip under review (or the count failed to load).
    ...(!flags || (page?.items ?? []).some((job) => flagsByJob.has(job.id))
      ? [
          {
            key: "trips",
            header: "Trips under review",
            align: "end" as const,
            cell: (job: Job) => {
              const open = flagsByJob.get(job.id) ?? [];
              if (!flags) return "Unavailable";
              if (!open.length) return "—";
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
                  {canJobs && job.status === "accepted" ? (
                    readiness.get(job.id)?.ready ? (
                      <ActionDialog
                        label="Start job"
                        variant="link"
                        title={`Start ${job.driver_profile?.full_name ?? "this"}'s job?`}
                        confirmLabel="Start job"
                        action={startJobAction}
                        hidden={{ assignment_id: job.id }}
                      />
                    ) : (
                      <span className="text-muted">
                        {job.fitting?.fit_by
                          ? fittingStatus(job.fitting)
                          : readiness.get(job.id)
                            ? jobBlocker(readiness.get(job.id))
                            : "Couldn't check if it can start"}
                      </span>
                    )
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
    <div className="grid gap-6">
      {find ? <Matching api={api} campaign={campaign} area={area} offset={offset} /> : null}
      {canPhotos && !photos ? (
        <Unavailable retryHref={here}>Couldn&apos;t load photos to review</Unavailable>
      ) : null}
      <FilterChips
        label="Which cars"
        items={[
          { href: `${root}?tab=cars`, label: "Current", active: !all },
          { href: `${root}?tab=cars&jobs=all`, label: "All", active: all },
        ]}
      />
      <section className="staff-surface" aria-label="Cars">
        {!page ? (
          <Unavailable retryHref={here} />
        ) : (
          <>
            <DataTable
              caption="Cars on this campaign"
              rows={page.items}
              rowKey={(job) => job.id}
              columns={columns}
              stack="rows"
              empty={
                <Empty>{all ? "No cars yet." : "No cars offered, accepted or running."}</Empty>
              }
            />
            <div className="px-4 pb-4 sm:px-6">
              <Pagination
                total={page.total}
                limit={PAGE}
                offset={find ? 0 : offset}
                hrefFor={(next) => `${root}?tab=cars${all ? "&jobs=all" : ""}&offset=${next}`}
              />
            </div>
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
      <form role="search" aria-label="Find cars" className="staff-toolbar px-4 pt-4 sm:px-6">
        <input type="hidden" name="tab" value="cars" />
        <input type="hidden" name="find" value="1" />
        <label>
          Usually drives in
          <select name="area" defaultValue={area ?? ""}>
            <option value="">Any area</option>
            {DISTRICTS.map((district) => (
              <option key={district} value={district}>
                {DISTRICT_NAMES[district]}
              </option>
            ))}
          </select>
        </label>
        <div className="staff-toolbar-actions">
          <button type="submit" className="staff-btn staff-btn-secondary">
            Search
          </button>
          {area ? (
            <Link href={`${root}?tab=cars&find=1`} className="staff-link px-2">
              Clear
            </Link>
          ) : null}
        </div>
      </form>
      <p className="staff-sub px-4 pb-2 sm:px-6">
        Drivers who usually drive near the campaign come first, then those with fewer jobs now. A
        car that already has an offer or a job on this campaign, or whose job here has ended,
        isn&apos;t listed: it can&apos;t be offered this campaign again.
      </p>
      {!page ? (
        <Unavailable retryHref={href(offset)} />
      ) : (
        <>
          <DataTable
            caption="Drivers and cars to offer"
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
                cell: (candidate) =>
                  [candidate.vehicle_plate_number, candidate.vehicle_make, candidate.vehicle_model]
                    .filter(Boolean)
                    .join(" · "),
              },
              {
                key: "areas",
                header: "Usual areas",
                cell: (candidate) =>
                  candidate.near_areas.length ? (
                    `Usually drives near: ${areaNames(candidate.near_areas)}`
                  ) : (
                    <span className="staff-sub">{areaNames(candidate.usual_areas)}</span>
                  ),
              },
              {
                key: "jobs",
                header: "Jobs now",
                align: "end",
                cell: (candidate) => (
                  <span className="staff-num">{candidate.components.driver_load}</span>
                ),
              },
              {
                key: "offer",
                header: "Offer",
                align: "end",
                cell: (candidate) => (
                  <ActionDialog
                    label="Offer"
                    variant="secondary"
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
          <div className="px-4 pb-4 sm:px-6">
            <Pagination total={page.total} limit={PAGE} offset={offset} hrefFor={href} />
          </div>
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
  if (!page || !designs) return <Unavailable retryHref={here} />;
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
                  {creative.width_px && creative.height_px
                    ? `${creative.width_px} × ${creative.height_px} px · `
                    : ""}
                  Updated {shortDay(creative.updated_at)}
                </p>
                <p className="staff-sub">
                  {newDesigns.has(creative.id)
                    ? "New design. Its QR scans count under the design it replaces."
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
        <Unavailable retryHref={here} />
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
              title={isFreeExtension(change) ? "Free extra time" : "Change request"}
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
                    ? "The campaign's dates changed after this time was given, so it can no longer be applied. Operations can give extra time again on the Overview tab."
                    : "The campaign changed after this request, so it can no longer be applied. Once it is rejected, the advertiser can send a new one."}
                </p>
              ) : funding ? (
                <p className="staff-note">
                  {behind
                    ? `The advertiser's own change of dates goes first: ${whoActsNext(behind)}. After that, this must be applied`
                    : isCovered(change)
                      ? "The driver pay limit covers this now. Operations must apply it"
                      : whoActsNext(change)}{" "}
                  {changeDeadline(change)}, when the campaign ends. After that this change
                  can&apos;t be applied.
                </p>
              ) : null}
              <CampaignChangeSummary
                change={change}
                currency={campaign.currency}
                count={shortens(change) ? count : undefined}
              />
              {shortens(change) && !count ? (
                <Unavailable retryHref={here}>Couldn&apos;t load the guarantee</Unavailable>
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

async function ResultsTab({
  api,
  campaignId,
  offset,
  here,
  staffId,
  canDownload,
}: {
  api: Api;
  campaignId: string;
  offset: number;
  here: string;
  staffId?: string;
  canDownload: boolean;
}) {
  const page = await api
    .GET("/api/v1/admin/reports", {
      params: { query: { campaign_id: campaignId, limit: PAGE, offset } },
    })
    .then(({ data }) => data)
    .catch(adminValueFailure);
  return (
    <section aria-label="Results">
      {staffId ? <RerunReportForm key={staffId} campaignId={campaignId} staffId={staffId} /> : null}
      <div className="staff-surface">
        {!page ? (
          <Unavailable retryHref={here} />
        ) : (
          <>
            <DataTable
              caption="Reports"
              rows={newestFirst(page.items)}
              rowKey={(report) => report.id}
              empty={<Empty>No reports yet.</Empty>}
              columns={[
                {
                  key: "period",
                  header: "Period",
                  cell: (report) => (
                    <span className="staff-num">
                      {formatDateRange(report.start_date, report.end_date)}
                    </span>
                  ),
                },
                {
                  key: "kind",
                  header: "Kind",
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
                          <span className="staff-num">{report.version}</span>
                        ),
                      },
                    ]
                  : []),
                ...(page.items.some((report) => report.status !== "ready")
                  ? [
                      {
                        key: "status",
                        header: "Status",
                        cell: (report: (typeof page.items)[number]) =>
                          report.status === "ready" ? (
                            <Chip tone="green">Ready</Chip>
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
            <div className="px-4 pb-4 sm:px-6">
              <Pagination
                total={page.total}
                limit={PAGE}
                offset={offset}
                hrefFor={(next) => `/admin/campaigns/${campaignId}?tab=results&offset=${next}`}
              />
            </div>
          </>
        )}
      </div>
    </section>
  );
}

type CancellationRequest = { id: string; party_name: string; created_at: string };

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
    ? request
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
  return request?.category === "campaign_cancellation" &&
    request.campaign_id === campaignId &&
    request.with_operations
    ? request
    : undefined;
}
