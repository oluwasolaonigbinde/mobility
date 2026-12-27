import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import { ActivityList } from "@/components/staff/activity-list";
import {
  ActionDialog,
  DialogField,
  type ActionDialogProps,
  type MoreItem,
} from "@/components/staff/action-dialog";
import { Chip, type ChipTone } from "@/components/staff/chips";
import { MailLink, PhoneLink } from "@/components/staff/contact-links";
import { DataTable, TableToolbar } from "@/components/staff/data-table";
import { ListFoot } from "@/components/staff/list-foot";
import { FiguresBand } from "@/components/staff/figures-band";
import { RecordHeader } from "@/components/staff/record-header";
import { Facts, Panel } from "@/components/staff/review-layout";
import { RouteLine } from "@/components/staff/route-line";
import { Empty, Unavailable } from "@/components/staff/states";
import { TransferTrips } from "@/components/staff/transfer-trips";
import { CountryOptions } from "@/components/ui/country-options";
import { ViewTabs } from "@/components/ui/tabs";
import { earlyEndLines } from "@/lib/assignments/job-end";
import { adminValueFailure } from "@/lib/api/admin-read";
import { createApiClient } from "@/lib/api/client";
import type { components } from "@/lib/api/schema";
import { ApiError } from "@/lib/api/errors";
import { fittingLines, HOLD_UPS } from "@/lib/assignments/start-message";
import { formatDate, formatWhen } from "@/lib/format";
import { getSessionToken } from "@/lib/auth/session";
import { requireStaff } from "@/lib/staff/access";
import { readActivity } from "@/lib/staff/activity";
import { carLook, carWords } from "@/lib/staff/car-states";
import { documentKinds, documentLabel, reasonWords } from "@/lib/staff/documents";
import { dayRange, moneyFigure, shortDay } from "@/lib/staff/format";
import { isIdle, jobLook, lastDrove } from "@/lib/staff/job-states";
import { NONE } from "@/lib/staff/none";
import { overpaidLines } from "@/lib/staff/payouts";
import { oneOf } from "@/lib/staff/query";
import {
  appliedNote,
  DRIVER_STAGE_TONES,
  DRIVER_STAGE_WORDS,
  NOT_APPROVED_WORDS,
  driverStops,
  shownStage,
  stageLines,
} from "@/lib/staff/driver-stages";
import { NamedActions } from "@/lib/staff/named-actions";
import { driverActions, type DriverAction } from "@/lib/staff/record-actions";
import { readDriver } from "../../entity-reads";
import { deductAction, processTripAction } from "../../payouts/actions";
import { offerJobAction } from "../../assignments/actions";
import { JobCancelDialog } from "../../assignments/job-cancel-dialog";
import { BankCheckFields } from "./bank-check-fields";
import { changeFleetDialog, FleetPanel, readOtherFleets } from "./fleet-panel";
import { OfferFields } from "../../assignments/offer-fields";
import { addCarAction, carStatusAction, editDriverAction } from "../../fleet-actions";
import {
  checkBankAction,
  driverStatusAction,
  paintingDoneAction,
  resendSetupLinkAction,
} from "../actions";
import { phoneCheckAction } from "../phone-verification-actions";
import { backFallback } from "@/lib/staff/back-trail";
import { PAINTING_EARNED, paintingCount } from "@/lib/driver/profile-views";
import { areaNames } from "@/lib/driver/usual-areas";
import { UsualAreasField } from "@/components/driver/usual-areas-field";

type Driver = components["schemas"]["AdminDriverProfileRead"];
type Documents = components["schemas"]["AdminDriverDocumentsRead"];

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PAGE = 25;
const TABS = [
  { id: "overview", label: "Overview" },
  { id: "documents", label: "Documents" },
  { id: "cars", label: "Cars" },
  { id: "jobs", label: "Jobs" },
  { id: "trips", label: "Trips" },
  { id: "payments", label: "Payments" },
  { id: "activity", label: "Activity" },
] as const;
type Tab = (typeof TABS)[number]["id"];

const REVIEW: Record<string, { label: string; tone?: ChipTone }> = {
  not_submitted: { label: "Not sent" },
  pending_review: { label: "In review", tone: "gold" },
  approved: { label: "Approved", tone: "quiet" },
  rejected: { label: "Changes asked", tone: "red" },
  expired: { label: "Expired", tone: "red" },
};
const FLAG: Record<string, { label: string; tone?: ChipTone }> = {
  open: { label: "In review", tone: "gold" },
  confirmed: { label: "Problem confirmed", tone: "red" },
  dismissed: { label: "Cleared", tone: "quiet" },
};

function look(map: Record<string, { label: string; tone?: ChipTone }>, value: string) {
  const found = map[value] ?? { label: "Unknown" };
  return <Chip tone={found.tone}>{found.label}</Chip>;
}

function offsetOf(value: string | undefined) {
  const number = Math.floor(Number(value));
  return Number.isFinite(number) && number > 0 ? number : 0;
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ driverId: string }>;
}): Promise<Metadata> {
  const { driverId } = await params;
  if (!UUID.test(driverId)) return { title: "Driver" };
  try {
    const { data } = await readDriver(driverId);
    return { title: data?.full_name ?? "Driver" };
  } catch (error) {
    adminValueFailure(error);
    return { title: "Driver" };
  }
}

export default async function DriverPage({
  params,
  searchParams,
}: {
  params: Promise<{ driverId: string }>;
  searchParams: Promise<{ tab?: string; offset?: string; status?: string }>;
}) {
  const access = await requireStaff();
  const { driverId } = await params;
  const query = await searchParams;
  if (!UUID.test(driverId)) notFound();
  const tab: Tab = TABS.find((item) => item.id === query.tab)?.id ?? "overview";
  const offset = offsetOf(query.offset);
  const root = `/admin/drivers/${driverId}`;
  const here = tab === "overview" ? root : `${root}?tab=${tab}`;
  const api = createApiClient(await getSessionToken());

  const driver = await readDriver(driverId)
    .then(({ data }) => data)
    .catch((error: unknown) => {
      if (error instanceof ApiError && [404, 422].includes(error.status)) notFound();
      return adminValueFailure(error);
    });
  if (!driver)
    return (
      <>
        <RecordHeader back={backFallback("driver", access.departments)} title="Driver" />
        <div className="staff-surface">
          <Unavailable what="this driver" retryHref={here} />
        </div>
      </>
    );

  const canOffer = access.can("assignments.manage");
  const canMove = access.can("drivers.manage") && driver.onboarding_status !== "rejected";
  const [documents, phone, activeCars, campaigns, otherFleets] = await Promise.all([
    api
      .GET("/api/v1/admin/drivers/{driver_profile_id}/documents", {
        params: { path: { driver_profile_id: driverId } },
      })
      .then(({ data }) => data)
      .catch(adminValueFailure),
    access.can("driver_contact.manage")
      ? api
          .GET("/api/v1/admin/phone-verification-challenges", {
            params: { query: { driver_profile_id: driverId, limit: 1 } },
          })
          .then(({ data }) => data?.items[0])
          .catch(adminValueFailure)
      : undefined,
    canOffer
      ? api
          .GET("/api/v1/admin/vehicles", {
            // D221: the cars the work gate would accept now, by the server's one rule.
            params: { query: { driver_profile_id: driverId, work_ready: true, limit: 25 } },
          })
          .then(({ data }) => data?.items)
          .catch(adminValueFailure)
      : undefined,
    canOffer
      ? api
          .GET("/api/v1/admin/campaigns", {
            params: { query: { assignable: true, limit: 100 } },
          })
          .then(({ data }) => data?.items)
          .catch(adminValueFailure)
      : undefined,
    // For the Fleet panel on Overview, or to add a driver who has no fleet yet.
    canMove && (!driver.fleet || tab === "overview") ? readOtherFleets(api, driver) : undefined,
  ]);

  const person = documents?.person_payee;
  // The same tests as the staff queues: none holds a driver who was not approved or a first
  // application that is not all in yet, and a person waits for Compliance only once Finance
  // has checked the bank account.
  const reviewable = driver.onboarding_status !== "rejected" && documents?.review_open === true;
  const pendingCar = reviewable
    ? documents?.vehicles?.find((stage) => stage.status === "pending_review" && stage.vehicle_id)
    : undefined;
  const personPending =
    reviewable &&
    person?.status === "pending_review" &&
    (person.bank_account_verified || !person.bank_account_version_id);
  // The account that waits for Finance: the one sent with the papers, or the own account of a
  // driver who has since joined a fleet and is still owed pay on it.
  const uncheckedBank =
    driver.own_account && !driver.own_account.checked
      ? driver.own_account.bank_account_version_id
      : reviewable && person && !person.bank_account_verified
        ? person.bank_account_version_id
        : undefined;
  // Cars whose documents wait for Compliance, as on Cars; unknown when the documents can't be read.
  const carsInReview = documents
    ? new Set(
        (reviewable ? (documents.vehicles ?? []) : [])
          .filter((stage) => stage.status === "pending_review" && stage.vehicle_id)
          .map((stage) => stage.vehicle_id!),
      )
    : undefined;
  const { primary, more } = driverActions((cap) => access.can(cap), {
    onboardingStatus: driver.onboarding_status,
    loginStatus: driver.login_status,
    personPending,
    onJob: driver.stage === "on_a_job",
    carPending: Boolean(pendingCar),
    bankUnchecked: Boolean(uncheckedBank),
    setupLinkOpen: Boolean(
      driver.application_id && driver.account_setup && driver.account_setup.state !== "used",
    ),
    phoneCheckOpen: Boolean(phone),
    paintingDue: Boolean(driver.painting.due_milestone),
    applied: Boolean(driver.application_id),
    workBlocked: driver.work_blocks.length > 0,
    // Fleets that couldn't be read keep the action: its pop-up says so.
    canJoinFleet: !driver.fleet && (!otherFleets || otherFleets.length > 0),
  });

  const name = driver.full_name;
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Lagos" }).format(new Date());
  const reviewHref =
    personPending && access.can("identity.decide")
      ? `/admin/compliance/drivers/${driverId}`
      : pendingCar
        ? `/admin/compliance/cars/${pendingCar.vehicle_id}`
        : undefined;
  const offerCars = (activeCars ?? []).map((car) => ({
    id: car.id,
    label: [car.plate_number, carWords({ make: car.make, model: car.model })]
      .filter(Boolean)
      .join(", "),
  }));
  const offerDialog = (variant: "primary" | "secondary") => ({
    label: "Offer a job",
    title: `Offer ${name} a job`,
    confirmLabel: "Send offer",
    action: offerJobAction,
    variant,
    hidden: { driver_profile_id: driverId, name },
    children:
      campaigns && activeCars ? (
        <OfferFields
          campaigns={campaigns.map((item) => ({ id: item.id, label: item.name }))}
          cars={offerCars}
        />
      ) : (
        <Unavailable what="the campaigns and cars" />
      ),
  });

  const dialogs: Record<
    Exclude<DriverAction, "review">,
    Omit<MoreItem & { kind: "dialog" }, "kind">
  > = {
    check_bank: {
      label: "Check bank details",
      title: "Check bank details",
      confirmLabel: "Mark as checked",
      action: checkBankAction,
      hidden: { bank_account_version_id: uncheckedBank ?? "" },
      children: uncheckedBank ? (
        <BankCheckFields versionId={uncheckedBank} />
      ) : (
        <Unavailable what="the bank details" />
      ),
    },
    resend_link: {
      label: "Resend setup link",
      title: "Resend setup link?",
      description: driver.email,
      confirmLabel: "Send link",
      action: resendSetupLinkAction,
      hidden: {
        application_id: driver.application_id ?? "",
        client_request_id: crypto.randomUUID(),
        name,
      },
    },
    offer_job: offerDialog("primary"),
    edit: {
      label: "Edit details",
      title: "Edit details",
      confirmLabel: "Save",
      action: editDriverAction,
      hidden: { driver_profile_id: driverId },
      children: (
        <>
          <DialogField label="Licence number">
            <input
              name="license_number"
              maxLength={128}
              defaultValue={driver.license_number ?? ""}
            />
          </DialogField>
          <DialogField label="Country">
            <select name="country_code" defaultValue={driver.country_code?.toUpperCase() ?? ""}>
              <option value="">Not set</option>
              <CountryOptions saved={driver.country_code?.toUpperCase()} />
            </select>
          </DialogField>
          <UsualAreasField staff chosen={driver.usual_areas} />
        </>
      ),
    },
    add_car: {
      label: "Add car",
      title: "Add car",
      confirmLabel: "Add car",
      // Someone who applied has every car checked: this one waits for its papers.
      description: driver.application_id
        ? "The driver then sends its papers in Profile, and Compliance checks them."
        : undefined,
      action: addCarAction,
      hidden: {
        user_id: driver.user_id,
        vehicle_type: "car",
        status: driver.application_id ? "pending" : "active",
      },
      children: <CarFields />,
    },
    add_to_fleet: changeFleetDialog(driver, otherFleets),
    suspend: {
      label: "Suspend driver",
      title: `Suspend ${name}?`,
      description:
        "They can't take jobs or start trips until restored. A running job isn't cancelled.",
      confirmLabel: "Suspend",
      tone: "danger",
      action: driverStatusAction,
      hidden: { driver_id: driverId, status: "suspended", name },
    },
    turn_down: {
      label: "Don't approve",
      title: `Don't approve ${name}?`,
      description: NOT_APPROVED_WORDS,
      confirmLabel: "Don't approve",
      tone: "danger",
      action: driverStatusAction,
      hidden: { driver_id: driverId, status: "rejected", name },
    },
    restore: {
      label: "Restore driver",
      title: `Restore ${name}?`,
      confirmLabel: "Restore",
      action: driverStatusAction,
      hidden: { driver_id: driverId, status: "active", name },
    },
    phone_check: {
      label: "Verify phone number",
      title: "Verify phone number",
      confirmLabel: "Verify",
      action: phoneCheckAction,
      hidden: { driver_profile_id: driverId, challenge_id: phone?.id ?? "" },
      children: (
        <>
          <DialogField label="Code received">
            <input
              name="code"
              required
              inputMode="numeric"
              pattern="[0-9]{6}"
              maxLength={6}
              autoComplete="off"
            />
          </DialogField>
          <DialogField label="Sent from" hint="With the country code">
            <input name="sender_phone" type="tel" required maxLength={32} autoComplete="off" />
          </DialogField>
        </>
      ),
    },
    painting_done: {
      label: "Painting done",
      title: `Record ${name}'s free car painting?`,
      description: `Earned by completing ${driver.painting.due_milestone} campaigns.`,
      confirmLabel: "Record painting",
      action: paintingDoneAction,
      hidden: {
        driver_id: driverId,
        milestone: String(driver.painting.due_milestone),
        name,
      },
      children: (
        <DialogField label="Date done">
          <input name="done_on" type="date" required max={today} defaultValue={today} />
        </DialogField>
      ),
    },
  };

  const primaryControl =
    primary === "review" && reviewHref ? (
      <Link href={reviewHref} className="staff-btn staff-btn-primary">
        Review
      </Link>
    ) : primary && primary !== "review" ? (
      <ActionDialog {...dialogs[primary]} variant="primary" />
    ) : null;
  // On the Cars tab its own Add car button is the one shown.
  const moreItems: MoreItem[] = more.flatMap((action): MoreItem[] =>
    action === "add_car" && tab === "cars"
      ? []
      : action === "review"
        ? reviewHref
          ? [{ kind: "link", label: "Review", href: reviewHref }]
          : []
        : [{ kind: "dialog", ...dialogs[action] }],
  );

  const stage = shownStage(driver);
  // No line for a stopped driver: it would point at a stage they can't move to.
  const onRoute = ["applied", "approved", "available", "on_a_job"].includes(stage);
  const unfinished = stage === "applied" && documents?.review_open === false;
  const reasons =
    stage === "applied"
      ? [
          // The same words as this applicant's row on Drivers.
          appliedNote(
            driver,
            documents && {
              person: personPending,
              bank: Boolean(uncheckedBank),
              car: Boolean(pendingCar),
              complete: true,
            },
          ),
        ]
      : stageLines(driver);
  const chip = <Chip tone={DRIVER_STAGE_TONES[stage]}>{DRIVER_STAGE_WORDS[stage]}</Chip>;

  return (
    <>
      <RecordHeader
        back={backFallback("driver", access.departments)}
        title={name}
        // The line's pin is the stage to come, so the stage reached is the chip. When the line
        // itself ends on it, or starts there, the chip is only for a phone without the line.
        status={
          stage === "on_a_job" || unfinished ? (
            tab === "overview" ? undefined : (
              <span className="sm:hidden">{chip}</span>
            )
          ) : (
            chip
          )
        }
        brief={tab !== "overview"}
        note={reasons.map((line) => (
          <p key={line} className="staff-sub">
            {line}
          </p>
        ))}
        sub={driver.phone ? <PhoneLink number={driver.phone} /> : undefined}
        primary={
          primaryControl || moreItems.length ? (
            <>
              <NamedActions items={moreItems} />
              {primaryControl}
            </>
          ) : undefined
        }
        tabs={
          <ViewTabs
            label="Driver"
            items={TABS.map((item) => ({
              href: item.id === "overview" ? root : `${root}?tab=${item.id}`,
              label: item.label,
              active: item.id === tab,
            }))}
          />
        }
      >
        {onRoute ? (
          <RouteLine
            label="Driver progress"
            stops={driverStops(
              stage,
              driver.fleet_name && !person?.bank_account_version_id
                ? null
                : Boolean(person?.bank_account_verified),
              undefined,
              !documents ||
                (documents.review_open && Boolean(documents.person_payee.submission_id)),
            )}
          />
        ) : null}
      </RecordHeader>
      {tab === "overview" ? (
        <Overview
          driver={driver}
          api={api}
          canComplaints={access.can("complaints.handle")}
          fleet={
            <FleetPanel
              driver={driver}
              others={otherFleets}
              canMove={canMove}
              canRestore={access.can("drivers.status")}
              canAddBank={access.can("bank.manage")}
            />
          }
        />
      ) : tab === "documents" ? (
        <DocumentsTab
          documents={documents}
          fleetName={driver.fleet_name}
          turnedDown={driver.onboarding_status === "rejected"}
          retry={here}
        />
      ) : tab === "cars" ? (
        <CarsTab
          api={api}
          driverId={driverId}
          offset={offset}
          here={here}
          canManage={access.can("drivers.manage")}
          addCar={more.includes("add_car") ? dialogs.add_car : undefined}
          carsInReview={carsInReview}
        />
      ) : tab === "jobs" ? (
        <JobsTab api={api} driverId={driverId} offset={offset} here={here} canCancel={canOffer} />
      ) : tab === "trips" ? (
        <TripsTab
          api={api}
          driverId={driverId}
          driverName={driver.full_name}
          offset={offset}
          here={here}
          canReview={access.can("trip_checks.decide") || access.can("disputes.reply")}
          canDeduct={access.can("pay_corrections.manage")}
          canRecalculate={access.can("system.tools")}
        />
      ) : tab === "payments" ? (
        <PaymentsTab
          api={api}
          driverId={driverId}
          driverName={driver.full_name}
          status={oneOf(["paid", "sending", "failed"] as const, query.status)}
          offset={offset}
        />
      ) : (
        <section className="staff-surface" aria-label="Activity">
          <ActivityList
            page={await readActivity(api, "driver", driverId, offset).catch(adminValueFailure)}
            offset={offset}
            retryHref={here}
            hrefFor={(next) => `${root}?tab=activity&offset=${next}`}
          />
        </section>
      )}
    </>
  );
}

function CarFields() {
  return (
    <>
      <DialogField label="Plate number">
        <input name="plate_number" required minLength={2} maxLength={32} autoComplete="off" />
      </DialogField>
      <div className="staff-two">
        <DialogField label="Make">
          <input name="make" maxLength={80} />
        </DialogField>
        <DialogField label="Model">
          <input name="model" maxLength={80} />
        </DialogField>
      </div>
      <div className="staff-two">
        <DialogField label="Year">
          <input name="year" required inputMode="numeric" pattern="[0-9]{4}" maxLength={4} />
        </DialogField>
        <DialogField label="Colour">
          <input name="color" maxLength={40} />
        </DialogField>
      </div>
      <DialogField label="Plate country">
        <select name="plate_country_code" required defaultValue="NG">
          <CountryOptions />
        </select>
      </DialogField>
    </>
  );
}

type Api = ReturnType<typeof createApiClient>;

async function Overview({
  driver,
  api,
  canComplaints,
  fleet,
}: {
  driver: Driver;
  api: Api;
  canComplaints: boolean;
  fleet: ReactNode;
}) {
  // The driver's accepted or started job, whatever their stage (D221), from the same read.
  const job = driver.current_job;
  const complaints = await api
    .GET("/api/v1/admin/complaints", {
      params: { query: { user_id: driver.user_id, status: "open", limit: 1 } },
    })
    .then(({ data }) => data?.total)
    .catch(adminValueFailure);
  const setup = driver.account_setup;
  const login =
    driver.login_status === "suspended" || driver.login_status === "disabled"
      ? "Turned off"
      : setup?.state === "sent"
        ? `Link sent ${shortDay(setup.sent_at) ?? ""}`.trim()
        : setup?.state === "expired"
          ? "Link expired"
          : "Not set up";
  const complaintsHref = `/admin/customer-service?user=${driver.user_id}`;
  // Someone never approved hasn't started counting towards a painting.
  const counts = !["applied", "not_approved"].includes(shownStage(driver));
  const items: { label: string; value: ReactNode }[] = [
    { label: "Email", value: <MailLink address={driver.email} /> },
    { label: "Usual areas", value: areaNames(driver.usual_areas) || undefined },
    { label: "Licence number", value: driver.license_number },
    ...(driver.login_status === "active" ? [] : [{ label: "Login", value: login }]),
    ...(counts
      ? [
          {
            label: "Completed campaigns",
            value: (
              <>
                {paintingCount(driver.painting)}
                {driver.painting.due_milestone ? (
                  <span className="staff-sub">{PAINTING_EARNED}</span>
                ) : null}
              </>
            ),
          },
        ]
      : []),
    ...(complaints === 0
      ? []
      : [
          {
            // The Inbox calls them messages; the link still opens the person's Inbox list.
            label: "Open messages",
            value:
              complaints === undefined ? (
                "Unavailable"
              ) : canComplaints ? (
                <Link href={complaintsHref} className="staff-link staff-num">
                  {complaints}
                </Link>
              ) : (
                <span className="staff-num">{complaints}</span>
              ),
          },
        ]),
  ];
  return (
    // A tall Current job leaves its extra height under the panels beside it, not between them.
    <div className="staff-cols xl:grid-rows-[auto_1fr]">
      <section className="staff-surface" aria-label="Details">
        <Facts items={items} />
      </section>
      {job ? (
        <div className="xl:row-span-2">
          <Panel title="Current job">
            <Facts
              narrow
              items={[
                {
                  label: "Campaign",
                  value: (
                    <Link href={`/admin/campaigns/${job.campaign_id}`} className="staff-link">
                      {job.campaign_name}
                    </Link>
                  ),
                },
                { label: "Car", value: job.plate },
                {
                  label: "Since",
                  value: job.started_at ? shortDay(job.started_at) : "Accepted, not started",
                },
              ]}
            />
          </Panel>
        </div>
      ) : null}
      {fleet}
    </div>
  );
}

function DocumentsTab({
  documents,
  fleetName,
  turnedDown,
  retry,
}: {
  documents: Documents | undefined;
  fleetName: string | null;
  turnedDown: boolean;
  retry: string;
}) {
  if (!documents)
    return (
      <section className="staff-surface" aria-label="Documents">
        <Unavailable what="the documents" retryHref={retry} />
      </section>
    );
  // The header says whose turn it is.
  if (!documents.review_open)
    return (
      <section className="staff-surface" aria-label="Documents">
        <Empty>{turnedDown ? "This application was not approved." : "No documents yet."}</Empty>
      </section>
    );
  const person = documents.person_payee;
  const cars = documents.vehicles ?? [];
  const now = new Date();
  const carState = (car: (typeof cars)[number]) => {
    const { status, valid_until: until } = car;
    if (["expired", "approved"].includes(status) && until && Date.parse(until) <= now.getTime())
      return <Chip tone="red">Approval expired</Chip>;
    // Never approved: the papers it was sent with were out of date.
    if (status === "expired") return <Chip tone="red">Documents expired</Chip>;
    if (status === "approved" && until)
      return <Chip tone="quiet">Approved until {formatDate(until)}</Chip>;
    return look(REVIEW, status);
  };
  return (
    <div className="staff-cols">
      <Panel title="Identity" action={look(REVIEW, person.status)}>
        <Facts
          items={[
            {
              label: "NIN",
              value: person.masked_nin ? (
                <span className="staff-secret">{person.masked_nin}</span>
              ) : undefined,
            },
            ...(person.decided_at
              ? [{ label: "Decided", value: shortDay(person.decided_at) }]
              : []),
            ...(person.status === "rejected"
              ? [{ label: "Changes asked", value: reasonWords(person.reason_code) }]
              : []),
            {
              label: "Bank",
              value: person.bank_account_verified
                ? "Checked"
                : person.bank_account_version_id
                  ? "Waiting for bank check"
                  : fleetName && `None: ${fleetName} is paid`,
            },
          ]}
        />
        <DocumentRows documents={person.documents} files={person.document_file_ids} />
      </Panel>
      <Panel title="Cars">
        {cars.length ? (
          <ol className="staff-history">
            {cars.map((car) => (
              <li key={car.submission_id ?? car.vehicle_id ?? car.plate_number}>
                <span className="flex flex-wrap items-center gap-2">
                  <span className="font-medium">{car.plate_number ?? "Car"}</span>
                  {carState(car)}
                </span>
                <span className="text-muted">
                  {(car.status === "rejected" && reasonWords(car.reason_code)) ||
                    carWords({ make: car.make, model: car.model })}
                </span>
              </li>
            ))}
          </ol>
        ) : (
          <Empty>No car documents yet.</Empty>
        )}
      </Panel>
    </div>
  );
}

function DocumentRows({
  documents,
  files,
}: {
  documents?: Record<string, components["schemas"]["DocumentReviewRead"]>;
  files?: Record<string, string | null | undefined> | null;
}) {
  const kinds = documentKinds(
    Object.fromEntries(Object.keys({ ...documents, ...files }).map((kind) => [kind, kind])),
  );
  if (!kinds.length) return null;
  return (
    <ol className="staff-history border-edge border-t">
      {kinds.map((kind) => {
        const doc = documents?.[kind];
        return (
          <li key={kind}>
            <span className="font-medium">{documentLabel(kind)}</span>
            {documentLines(doc).map((line) => (
              <span key={line} className="text-muted">
                {line}
              </span>
            ))}
          </li>
        );
      })}
    </ol>
  );
}

/** What there is to say of one document, a line each. */
function documentLines(doc: components["schemas"]["DocumentReviewRead"] | undefined): string[] {
  const day = doc?.expires_on ? formatDate(doc.expires_on) : undefined;
  if (doc?.status === "expired") return [day ? `Expired ${day}` : "Expired"];
  const lines = [
    doc?.status === "rejected" ? (reasonWords(doc.reason_code) ?? "Changes asked") : undefined,
    day ? `Expires ${day}` : undefined,
  ].filter((line) => line !== undefined);
  return lines.length ? lines : ["On file"];
}

async function CarsTab({
  api,
  driverId,
  offset,
  here,
  canManage,
  addCar,
  carsInReview,
}: {
  api: Api;
  driverId: string;
  offset: number;
  here: string;
  canManage: boolean;
  addCar: ActionDialogProps | undefined;
  /** Pending cars ready for Compliance; the others wait for documents. */
  carsInReview: Set<string> | undefined;
}) {
  const page = await api
    .GET("/api/v1/admin/vehicles", {
      params: { query: { driver_profile_id: driverId, limit: PAGE, offset } },
    })
    .then(({ data }) => data)
    .catch(adminValueFailure);
  type Car = components["schemas"]["AdminVehicleRead"];
  const now = new Date();
  const carMenu = (car: Car): MoreItem[] => {
    const change = (
      status: "active" | "inactive" | "suspended",
      label: string,
      danger = false,
    ) => ({
      kind: "dialog" as const,
      label,
      title: `${label} ${car.plate_number}?`,
      description:
        status === "active"
          ? undefined
          : "No new trip can start with this car until it's restored. A running job isn't cancelled.",
      confirmLabel: label,
      tone: danger ? ("danger" as const) : ("primary" as const),
      action: carStatusAction,
      hidden: { vehicle_id: car.id, status, plate: car.plate_number },
    });
    if (car.status === "active")
      return [change("suspended", "Suspend", true), change("inactive", "Retire")];
    if (car.status === "suspended" || car.status === "inactive")
      return [change("active", "Restore")];
    return [];
  };
  return (
    <section aria-label="Cars">
      {addCar ? (
        <div className="mb-4 flex justify-end">
          <ActionDialog {...addCar} variant="secondary" />
        </div>
      ) : null}
      <div className="staff-surface">
        {!page ? (
          <Unavailable what="cars" retryHref={here} />
        ) : (
          <>
            <DataTable
              caption="Cars"
              rows={page.items}
              rowKey={(car) => car.id}
              stack="rows"
              empty={<Empty>No cars yet.</Empty>}
              columns={[
                {
                  key: "plate",
                  header: "Plate",
                  cell: (car) => (
                    <span className="font-medium whitespace-nowrap">{car.plate_number}</span>
                  ),
                },
                {
                  key: "car",
                  header: "Car",
                  cell: (car) => carWords(car) ?? NONE,
                },
                {
                  key: "status",
                  header: "Status",
                  phone: "amount" as const,
                  cell: (car) => {
                    const state = carLook(car, carsInReview?.has(car.id), now);
                    return <Chip tone={state.tone}>{state.label}</Chip>;
                  },
                },
                {
                  key: "until",
                  header: "Approved until",
                  cell: (car) =>
                    car.approval_valid_until ? (
                      <span className="staff-num">
                        <span className="sm:hidden">Approved until </span>
                        {formatDate(car.approval_valid_until)}
                      </span>
                    ) : (
                      NONE
                    ),
                },
                ...(canManage
                  ? [
                      {
                        key: "actions",
                        header: "Action",
                        align: "end" as const,
                        cell: (car: Car) => {
                          const items = carMenu(car);
                          return items.length ? (
                            <span className="flex flex-wrap justify-end gap-x-4 gap-y-1">
                              <NamedActions items={items} name={car.plate_number} links />
                            </span>
                          ) : null;
                        },
                      },
                    ]
                  : []),
              ]}
            />
            <ListFoot
              total={page.total}
              limit={PAGE}
              offset={offset}
              hrefFor={(next) => `/admin/drivers/${driverId}?tab=cars&offset=${next}`}
            />
          </>
        )}
      </div>
    </section>
  );
}

async function JobsTab({
  api,
  driverId,
  offset,
  here,
  canCancel,
}: {
  api: Api;
  driverId: string;
  offset: number;
  here: string;
  canCancel: boolean;
}) {
  const page = await api
    .GET("/api/v1/admin/campaign-assignments", {
      params: { query: { driver_profile_id: driverId, limit: PAGE, offset } },
    })
    .then(({ data }) => data)
    .catch(adminValueFailure);
  if (!page)
    return (
      <section className="staff-surface" aria-label="Jobs">
        <Unavailable what="jobs" retryHref={here} />
      </section>
    );
  type Job = (typeof page.items)[number];
  const now = new Date();
  return (
    <section className="staff-surface" aria-label="Jobs">
      <DataTable
        caption="Jobs"
        rows={page.items}
        rowKey={(job) => job.id}
        stack="rows"
        empty={<Empty>No jobs yet.</Empty>}
        columns={[
          {
            key: "campaign",
            header: "Campaign",
            cell: (job) => (
              <Link
                href={`/admin/campaigns/${job.campaign_id}?tab=cars`}
                className="staff-row-link"
              >
                {job.campaign?.name ?? "Campaign"}
              </Link>
            ),
          },
          {
            key: "car",
            header: "Car",
            // A plate is read whole: never broken across lines.
            cell: (job) =>
              job.vehicle?.plate_number ? (
                <span className="whitespace-nowrap">{job.vehicle.plate_number}</span>
              ) : (
                NONE
              ),
          },
          {
            key: "status",
            header: "Status",
            phone: "amount" as const,
            // A running job on a paused campaign isn't running: it says why (D187).
            cell: (job) => {
              const look = jobLook(job);
              return <Chip tone={look.tone}>{look.label}</Chip>;
            },
            notes: (job) => [
              ...(job.fitting?.fit_by
                ? fittingLines(job.fitting, job.held_up_by)
                : [
                    job.held_up_by && job.held_up_by !== "paused" ? HOLD_UPS[job.held_up_by] : null,
                  ]),
              isIdle(job) ? lastDrove(job, now) : null,
            ],
          },
          {
            key: "dates",
            header: "Dates",
            cell: (job) => jobDates(job) ?? NONE,
            // An ended job's dates already say the day it ended.
            notes: (job) => earlyEndLines(job).slice(job.status === "finished" ? 1 : 0),
          },
          ...(canCancel
            ? [
                {
                  key: "actions",
                  header: "Action",
                  align: "end" as const,
                  cell: (job: Job) =>
                    ["offered", "accepted", "active"].includes(job.status) ? (
                      <JobCancelDialog
                        job={{
                          id: job.id,
                          status: job.status,
                          plate: job.vehicle?.plate_number,
                          campaign: job.campaign?.name,
                        }}
                      />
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
        hrefFor={(next) => `/admin/drivers/${driverId}?tab=jobs&offset=${next}`}
      />
    </section>
  );
}

/**
 * When a job was offered until it starts, then the days it ran. An offer that never ran adds
 * what became of it, when that was on another day.
 */
function jobDates(job: components["schemas"]["CampaignAssignmentRead"]): string | undefined {
  const ended =
    job.deactivated_at ??
    job.cancelled_at ??
    job.declined_at ??
    job.expired_at ??
    (job.status === "finished" ? job.ends_at : null);
  if (job.activated_at)
    return dayRange(job.activated_at, ended) ?? `Since ${shortDay(job.activated_at)}`;
  const offered = shortDay(job.offered_at);
  if (!offered) return undefined;
  const last = shortDay(ended);
  if (!last || last === offered) return `Offered ${offered}`;
  const over =
    job.status === "finished"
      ? "ended"
      : job.status === "cancelled" && !job.accepted_at
        ? "withdrawn"
        : job.status;
  return `Offered ${offered}, ${over} ${last}`;
}

const readBalance = (api: Api, driverId: string, currency: string) =>
  api
    .GET("/api/v1/admin/payout-batches/money-balances/{driver_profile_id}", {
      params: { path: { driver_profile_id: driverId }, query: { currency } },
    })
    .then(({ data }) => data)
    .catch(adminValueFailure);

async function TripsTab({
  api,
  driverId,
  driverName,
  offset,
  here,
  canReview,
  canDeduct,
  canRecalculate,
}: {
  api: Api;
  driverId: string;
  driverName: string;
  offset: number;
  here: string;
  canReview: boolean;
  canDeduct: boolean;
  /** Every row here is a calculated trip, the ones Recalculate runs again. */
  canRecalculate: boolean;
}) {
  const [trips, flags] = await Promise.all([
    api
      .GET("/api/v1/admin/payout-calculations", {
        params: { query: { driver_profile_id: driverId, limit: PAGE, offset } },
      })
      .then(({ data }) => data)
      .catch(adminValueFailure),
    api
      .GET("/api/v1/admin/fraud-flags", {
        params: { query: { driver_profile_id: driverId, limit: 100 } },
      })
      .then(({ data }) => data?.items)
      .catch(adminValueFailure),
  ]);
  if (!trips)
    return (
      <section className="staff-surface" aria-label="Trips">
        <Unavailable what="trips" retryHref={here} />
      </section>
    );
  const currency = trips.items[0]?.currency ?? "NGN";
  const balance = await readBalance(api, driverId, currency);
  const flagFor = new Map((flags ?? []).map((flag) => [flag.trip_session_id, flag]));
  // Left out only when the reviews were read and no trip here has one.
  const reviewed = !flags || trips.items.some((trip) => flagFor.has(trip.trip_session_id));
  return (
    <>
      <Overpaid balance={balance} driverName={driverName} currency={currency} />
      <section className="staff-surface" aria-label="Trips">
        <DataTable
          caption="Trips"
          rows={trips.items}
          rowKey={(trip) => trip.id}
          stack="rows"
          empty={<Empty>No trips yet.</Empty>}
          columns={[
            { key: "date", header: "Date", cell: (trip) => shortDay(trip.trip_started_at) ?? NONE },
            {
              key: "campaign",
              header: "Campaign",
              cell: (trip) => (
                <Link href={`/admin/campaigns/${trip.campaign_id}`} className="staff-link">
                  {trip.campaign_name}
                </Link>
              ),
            },
            {
              key: "pay",
              header: "Pay",
              align: "end",
              phone: "amount" as const,
              cell: (trip) => (
                <span className="staff-num">
                  {moneyFigure(trip.final_payout, trip.currency) ?? NONE}
                </span>
              ),
              notes: (trip) => [deductedWords(trip)],
            },
            ...(reviewed
              ? [
                  {
                    key: "review",
                    header: "Trip review",
                    cell: (trip: Trip) => {
                      const flag = flagFor.get(trip.trip_session_id);
                      if (!flag && flags) return NONE;
                      return (
                        <>
                          <span className="sm:hidden">Trip review: </span>
                          {!flag ? (
                            "Unavailable"
                          ) : canReview ? (
                            <Link
                              href={`/admin/compliance/trips/${flag.id}`}
                              className="staff-link"
                            >
                              {(FLAG[flag.status] ?? FLAG.open!).label}
                            </Link>
                          ) : (
                            look(FLAG, flag.status)
                          )}
                        </>
                      );
                    },
                  },
                ]
              : []),
            ...(canDeduct || canRecalculate
              ? [
                  {
                    key: "actions",
                    header: "Action",
                    align: "end" as const,
                    cell: (trip: Trip) => {
                      const deduct =
                        canDeduct &&
                        trip.ledger_entry &&
                        DEDUCTIBLE.has(trip.ledger_entry.status) ? (
                          <DeductDialog trip={trip} entry={trip.ledger_entry} />
                        ) : null;
                      return deduct || canRecalculate ? (
                        <span className="flex flex-wrap justify-end gap-x-4 gap-y-1">
                          {canRecalculate ? <RecalculateDialog trip={trip} /> : null}
                          {deduct}
                        </span>
                      ) : null;
                    },
                  },
                ]
              : []),
          ]}
        />
        <ListFoot
          total={trips.total}
          limit={PAGE}
          offset={offset}
          hrefFor={(next) => `/admin/drivers/${driverId}?tab=trips&offset=${next}`}
        />
      </section>
    </>
  );
}

type Trip = components["schemas"]["AdminPayoutCalculationRead"];
type LedgerEntry = components["schemas"]["PayoutLedgerEntrySummary"];
type PayoutLine = components["schemas"]["PayoutLineRowRead"];

/** Trip pay that still exists to take money off (not voided or reversed). */
const DEDUCTIBLE = new Set<LedgerEntry["status"]>(["pending", "available", "paid"]);

/** What staff already took off a trip, so nobody takes it twice. */
const deductedWords = (trip: Trip) =>
  Number(trip.deducted) > 0
    ? `${moneyFigure(trip.deducted, trip.currency)} already deducted`
    : undefined;

/** What each payee was overpaid. Says so when it couldn't be read: silence means nothing. */
function Overpaid({
  balance,
  driverName,
  currency,
}: {
  balance: Awaited<ReturnType<typeof readBalance>>;
  driverName: string;
  currency: string;
}) {
  const lines = balance
    ? overpaidLines(balance.overpaid, driverName, currency)
    : ["We couldn't check for overpayments. Refresh the page before you deduct anything."];
  return lines.map((line) => (
    <p key={line} className="staff-note staff-surface mb-4">
      {line}
    </p>
  ));
}

/** The trip a pop-up is about, one fact a line. */
function TripWords({ trip, pay }: { trip: Trip; pay?: string }) {
  const deducted = deductedWords(trip);
  return (
    <>
      <span className="block">
        {shortDay(trip.trip_started_at)}, {trip.campaign_name}.
      </span>
      {pay ? <span className="block">Pay {pay}.</span> : null}
      {deducted ? <span className="block">{deducted}.</span> : null}
    </>
  );
}

function RecalculateDialog({ trip }: { trip: Trip }) {
  return (
    <ActionDialog
      label="Recalculate"
      variant="link"
      title="Recalculate this trip?"
      description={`${formatWhen(trip.trip_started_at)}, ${trip.campaign_name}.`}
      confirmLabel="Recalculate"
      action={processTripAction}
      hidden={{ trip_id: trip.trip_session_id }}
    />
  );
}

function DeductDialog({ trip, entry }: { trip: Trip; entry: LedgerEntry }) {
  return (
    <ActionDialog
      label="Deduct"
      variant="link"
      title="Deduct from this trip"
      description={<TripWords trip={trip} pay={moneyFigure(entry.amount, entry.currency)} />}
      confirmLabel="Deduct"
      tone="danger"
      action={deductAction}
      hidden={{ entry_id: entry.id, currency: entry.currency, request_id: crypto.randomUUID() }}
    >
      <DialogField label={`Amount (${entry.currency === "NGN" ? "₦" : entry.currency})`}>
        <input name="amount" inputMode="decimal" required autoComplete="off" />
      </DialogField>
      <DialogField label="Day" hint="Only for a trip that ran past midnight.">
        <input name="lagos_day" type="date" />
      </DialogField>
      <DialogField label="Reason">
        <textarea name="reason" required minLength={3} maxLength={500} />
      </DialogField>
    </ActionDialog>
  );
}

/** Each payment's state in words, with the day it is about. */
const PAYMENT_WORDS: Record<
  PayoutLine["status"],
  { label: string; tone?: ChipTone; day: "paid_at" | "sent_at" | "failed_at" }
> = {
  paid: { label: "Paid", tone: "quiet", day: "paid_at" },
  sending: { label: "Sending", tone: "gold", day: "sent_at" },
  failed: { label: "Returned by the bank", tone: "red", day: "failed_at" },
};

/** The filter: what it asks the server for, and an empty list that names the state chosen. */
const PAYMENT_FILTERS = {
  all: { label: "All", state: undefined, empty: "No payments yet." },
  paid: { label: "Paid", state: "paid", empty: "Nothing paid yet." },
  sending: { label: "Sending", state: "sending", empty: "Nothing being sent." },
  failed: {
    label: "Returned by the bank",
    state: "returned",
    empty: "No payments returned by the bank.",
  },
} as const;

/** What the driver was paid, what is on its way and what failed: readable by every staff login. */
async function PaymentsTab({
  api,
  driverId,
  status,
  offset,
  driverName,
}: {
  api: Api;
  driverId: string;
  status: "paid" | "sending" | "failed" | undefined;
  offset: number;
  driverName: string;
}) {
  const { state, empty } = PAYMENT_FILTERS[status ?? "all"];
  const root = `/admin/drivers/${driverId}?tab=payments${status ? `&status=${status}` : ""}`;
  const [page, balance] = await Promise.all([
    api
      .GET("/api/v1/admin/payout-lines", {
        params: { query: { state, driver_profile_id: driverId, limit: PAGE, offset } },
      })
      .then(({ data }) => data)
      .catch(adminValueFailure),
    readBalance(api, driverId, "NGN"),
  ]);
  return (
    <>
      <FiguresBand
        label="Pay"
        figures={[
          { label: "To pay", value: moneyFigure(balance?.batch_payable, "NGN") },
          { label: "Paid", value: moneyFigure(balance?.cash_paid, "NGN") },
        ]}
      />
      <div className="mt-6">
        <Overpaid balance={balance} driverName={driverName} currency="NGN" />
      </div>
      <TableToolbar
        label="Filter payments"
        hidden={{ tab: "payments" }}
        autoApply
        filters={[
          {
            name: "status",
            label: "Status",
            value: status ?? "",
            options: Object.entries(PAYMENT_FILTERS).map(([value, { label }]) => ({
              value: value === "all" ? "" : value,
              label,
            })),
          },
        ]}
      />
      <section className="staff-surface" aria-label="Payments">
        {!page ? (
          <Unavailable what="payments" retryHref={offset ? `${root}&offset=${offset}` : root} />
        ) : (
          <DataTable<PayoutLine>
            caption="Payments"
            stack="rows"
            rows={page.items}
            rowKey={(row) => row.id}
            empty={<Empty>{empty}</Empty>}
            columns={[
              {
                key: "date",
                header: "Date",
                cell: (row) => (
                  <span className="staff-num">
                    {shortDay(row[PAYMENT_WORDS[row.status].day]) ?? NONE}
                  </span>
                ),
              },
              {
                key: "status",
                header: "Status",
                cell: (row) => (
                  <Chip tone={PAYMENT_WORDS[row.status].tone}>
                    {PAYMENT_WORDS[row.status].label}
                  </Chip>
                ),
                notes: (row) => [
                  row.fleet_name ? `to ${row.fleet_name}` : null,
                  // The server gives the bank's reason only to those who may read it.
                  row.failure_reason,
                ],
              },
              {
                key: "trips",
                header: "Trips",
                cell: (row) => <TransferTrips weeks={row.weeks} currency={row.currency} />,
              },
              {
                key: "by",
                header: "By",
                cell: (row) =>
                  row.automatic ? (
                    "Automatic"
                  ) : row.by_name ? (
                    <>
                      <span className="sm:hidden">By </span>
                      {row.by_name}
                    </>
                  ) : (
                    NONE
                  ),
              },
              {
                key: "amount",
                header: "Amount",
                align: "end",
                cell: (row) => (
                  <span className="staff-num">{moneyFigure(row.amount, row.currency) ?? NONE}</span>
                ),
              },
            ]}
          />
        )}
        {page ? (
          <ListFoot
            total={page.total}
            limit={PAGE}
            offset={offset}
            hrefFor={(next) => (next ? `${root}&offset=${next}` : root)}
          />
        ) : null}
      </section>
    </>
  );
}
