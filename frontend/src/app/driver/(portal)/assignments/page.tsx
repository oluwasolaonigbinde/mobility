import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import type { ReactNode } from "react";
import { createApiClient } from "@/lib/api/client";
import { getSessionToken } from "@/lib/auth/session";
import { BackLink } from "@/components/ui/back-link";
import { buttonClass } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Panel } from "@/components/ui/panel";
import { StatusChip } from "@/components/ui/status-chip";
import { PortalIcon } from "@/components/brand/portal-icon";
import { AssignmentActions } from "./assignment-actions";
import { InstallationEvidenceActions } from "./installation-evidence-actions";
import {
  answerBy,
  assignmentStatusMeta as statusMeta,
  canAcceptOffer,
  canLeaveJob,
  groupAssignments,
  jobCardState,
  jobDatesLine,
  jobExtension,
  jobPay,
  jobsNote,
  jobTitle,
  jobVisual,
  NO_JOBS_YET,
  OFFER_EXTENSION_NOTE,
  PAST_JOBS_SHOWN,
  pastJob,
  type DriverAssignment as Assignment,
  type DriverInstallationEvidence as Evidence,
  type InstallationEvidencePolicy as EvidencePolicy,
} from "@/lib/driver/assignments";
import { paidToText } from "@/lib/apply/application-rules";
import { readDriverApi } from "@/lib/driver/api-read";
import { CurrentJobProblem } from "@/components/driver/current-job-problem";
import { DriverDataUnavailable } from "@/components/driver/data-unavailable";
import { FreshDriverAuthority } from "@/components/driver/fresh-authority";
import { JobExtension } from "@/components/driver/job-extension";
import { JobVisual } from "@/components/driver/job-visual";

export const metadata: Metadata = { title: "Jobs" };

const JOBS = "/driver/assignments";

function JobTerms({ a }: { a: Assignment }) {
  const { amount, rule } = jobPay(a);
  return (
    <div className="mt-4 text-sm">
      <p className="text-base font-semibold whitespace-nowrap tabular-nums">{amount}</p>
      {rule ? <p className="mt-1 leading-6">{rule}</p> : null}
      {a.paid_to ? <p className="mt-1">{paidToText(a.paid_to)}</p> : null}
    </div>
  );
}

function JobCard({
  a,
  policy,
  evidence,
  activeId,
  photoStatus,
  tripsPaused,
  now,
}: {
  a: Assignment;
  policy: EvidencePolicy;
  evidence: Evidence | undefined;
  activeId?: string;
  photoStatus?: string;
  tripsPaused: boolean;
  now: number;
}) {
  const { sentence, photos, openTrack } = jobCardState({
    a,
    evidence,
    activeId,
    photoStatus,
    tripsPaused,
    now,
  });
  const offer = a.status === "offered";
  const photosDue = Boolean(photos && !photos.afterFitting);
  const canAccept = !offer || canAcceptOffer(a);
  const answer = canAccept ? answerBy(a) : null;
  return (
    <Panel className="p-5" id={`photos-${a.id}`}>
      <div className="flex items-start justify-between gap-3">
        <h3 className="min-w-0 text-base font-semibold">{a.campaign?.name ?? "Campaign"}</h3>
        {/* A running job and an offer are named by the heading above them. */}
        {a.status === "accepted" ? (
          <StatusChip tone={statusMeta.accepted.tone}>{statusMeta.accepted.label}</StatusChip>
        ) : null}
      </div>
      {canAccept ? <p className="text-muted mt-1 text-sm">{jobDatesLine(a)}</p> : null}
      {answer ? <p className="mt-1 text-sm font-medium">{answer}</p> : null}
      <p className="text-muted mt-1 text-sm">Car {a.vehicle?.plate_number ?? "—"}</p>
      {sentence ? <p className="mt-3 text-sm leading-6">{sentence}</p> : null}
      <JobExtension view={jobExtension(a)} className="mt-4" />
      {offer ? null : (
        <InstallationEvidenceActions
          a={{ id: a.id, car_design: a.car_design, new_design: a.new_design }}
          requiredViews={policy.required_views}
          task={photos}
        />
      )}
      {openTrack ? (
        <Link
          href="/driver/track"
          // One main button: photos asked for now come before the next trip.
          className={buttonClass(photosDue ? "ghost" : "primary", "mt-4 w-full")}
        >
          Open Track
        </Link>
      ) : null}
      {canAccept ? <JobTerms a={a} /> : null}
      {offer && canAccept ? <p className="mt-3 text-sm leading-6">{OFFER_EXTENSION_NOTE}</p> : null}
      {canAccept ? <JobVisual visual={jobVisual(a)} /> : null}
      {offer || canLeaveJob(a) ? (
        <AssignmentActions
          assignmentId={a.id}
          campaignName={a.campaign?.name ?? "this job"}
          status={a.status}
          canAccept={canAccept}
        />
      ) : null}
    </Panel>
  );
}

function PastJob({ a, open }: { a: Assignment; open: boolean }) {
  const { ended, row, facts } = pastJob(a);
  return (
    <li>
      <details className="group" open={open}>
        <summary className="flex min-h-11 cursor-pointer items-center gap-3 px-5 py-3.5">
          <span className="min-w-0 flex-1">
            <span className="block text-sm font-medium">{a.campaign?.name ?? "Campaign"}</span>
            <span className="text-muted block text-sm">{row}</span>
          </span>
          {!ended ? (
            <StatusChip tone={statusMeta[a.status].tone}>{statusMeta[a.status].label}</StatusChip>
          ) : null}
          <PortalIcon
            name="down"
            className="text-muted size-5 shrink-0 transition-transform group-open:rotate-180"
          />
        </summary>
        <div className="px-5 pb-4 text-sm">
          {facts.map((fact) => (
            <p key={fact} className="text-muted leading-6">
              {fact}
            </p>
          ))}
          <JobTerms a={a} />
        </div>
      </details>
    </li>
  );
}

/** Every answer of this page but the jobs themselves, under its title. */
function JobsPage({
  title = "Jobs",
  one = false,
  children,
}: {
  title?: string;
  /** A link opened one job: the way to all of them comes first. */
  one?: boolean;
  children: ReactNode;
}) {
  return (
    <div className="animate-rise flex flex-col gap-4">
      <div>
        {one ? <BackLink href={JOBS}>All jobs</BackLink> : null}
        <h1 className="font-display text-2xl font-semibold tracking-tight">{title}</h1>
      </div>
      {children}
    </div>
  );
}

export default async function DriverAssignmentsPage({
  searchParams,
}: {
  searchParams?: Promise<{ assignment_id?: string; past?: string }>;
}) {
  const { assignment_id: selectedAssignmentId, past: pastShown } = (await searchParams) ?? {};
  const here = selectedAssignmentId
    ? `${JOBS}?assignment_id=${encodeURIComponent(selectedAssignmentId)}`
    : JOBS;
  const unavailable = (
    <JobsPage one={Boolean(selectedAssignmentId)}>
      <DriverDataUnavailable
        title="Your jobs couldn't be loaded"
        detail="Try again shortly."
        retryHref={here}
      />
    </JobsPage>
  );
  const api = createApiClient(await getSessionToken());
  const assignments = await readDriverApi(
    () =>
      selectedAssignmentId
        ? api
            .GET("/api/v1/driver/campaign-assignments/{assignment_id}", {
              params: { path: { assignment_id: selectedAssignmentId } },
            })
            .then(({ data, error }) => ({
              data: data ? { items: [data], total: 1, limit: 1, offset: 0 } : undefined,
              error,
            }))
        : api.GET("/api/v1/driver/campaign-assignments", { params: { query: { limit: 50 } } }),
    { notFoundIsMissing: Boolean(selectedAssignmentId) },
  );

  if (assignments.state === "auth") redirect("/login");
  if (assignments.state === "missing")
    return (
      <JobsPage>
        <EmptyState
          title="This job isn't on your account."
          action={
            <Link href={JOBS} className={buttonClass()}>
              See all jobs
            </Link>
          }
        />
      </JobsPage>
    );
  if (assignments.state !== "ready") return unavailable;

  const items = assignments.data.items;
  const evidencePolicy = await readDriverApi(() =>
    api.GET("/api/v1/driver/installation-evidence/policy"),
  );
  if (evidencePolicy.state === "auth") redirect("/login");
  if (evidencePolicy.state !== "ready") return unavailable;
  const evidenceHistories = await Promise.all(
    items.map(async (assignment) => {
      const history = await readDriverApi(() =>
        api.GET("/api/v1/driver/campaign-assignments/{assignment_id}/installation-evidence", {
          params: { path: { assignment_id: assignment.id } },
        }),
      );
      return [assignment.id, history] as const;
    }),
  );
  if (evidenceHistories.some(([, history]) => history.state === "auth")) redirect("/login");
  if (evidenceHistories.some(([, history]) => history.state !== "ready")) return unavailable;
  const active = await readDriverApi(() => api.GET("/api/v1/driver/campaign-assignments/active"));
  if (active.state === "auth") redirect("/login");
  if (active.state === "unavailable" && active.message)
    return (
      <JobsPage>
        <CurrentJobProblem message={active.message} />
      </JobsPage>
    );
  if (
    active.state !== "ready" ||
    (active.data.assignment && active.data.photo_status === "unavailable")
  )
    return unavailable;
  const evidenceByAssignment = new Map(
    evidenceHistories.map(([id, history]) => [
      id,
      history.state === "ready" ? history.data.items.at(-1) : undefined,
    ]),
  );
  // Only a note: the jobs stay readable when it can't be read.
  const profile = await readDriverApi(() => api.GET("/api/v1/driver/profile"));
  const note = profile.state === "ready" ? jobsNote(profile.data, items.length > 0) : null;
  const { current, offers, past } = groupAssignments(items);
  const pastRows = pastShown === "all" ? past : past.slice(0, PAST_JOBS_SHOWN);
  const now = new Date().getTime();
  const card = (a: Assignment) => (
    <JobCard
      key={a.id}
      a={a}
      now={now}
      activeId={active.data.assignment?.id}
      photoStatus={active.data.photo_status}
      tripsPaused={active.data.trips_paused}
      policy={evidencePolicy.data}
      evidence={evidenceByAssignment.get(a.id)}
    />
  );
  const pastList = (open: boolean) => (
    <Panel className="overflow-hidden">
      <ul className="divide-edge/60 divide-y">
        {pastRows.map((a) => (
          <PastJob key={a.id} a={a} open={open} />
        ))}
      </ul>
      {pastRows.length < past.length ? (
        <div className="border-edge/60 border-t px-5">
          <Link
            href={`${JOBS}?past=all#jobs-past`}
            className="text-green inline-flex min-h-11 items-center text-sm font-medium"
          >
            Show all {past.length}
          </Link>
        </div>
      ) : null}
    </Panel>
  );
  const one = selectedAssignmentId ? items[0] : undefined;

  return (
    <JobsPage title={one ? jobTitle(one) : undefined} one={Boolean(one)}>
      <FreshDriverAuthority
        refreshKey={crypto.randomUUID()}
        title="You're offline"
        detail="Reconnect to see your jobs."
        retryHref={here}
      >
        {note ? (
          <Panel className="p-5">
            <p>{note.text}</p>
            {note.renew ? (
              <Link
                href="/driver/profile#documents"
                className="text-green mt-2 inline-flex min-h-11 items-center font-medium"
              >
                See your documents
              </Link>
            ) : null}
          </Panel>
        ) : items.length === 0 ? (
          <EmptyState title={NO_JOBS_YET} />
        ) : null}

        {one ? (
          past.length ? (
            pastList(true)
          ) : (
            card(one)
          )
        ) : (
          <>
            {current.length ? (
              <section aria-labelledby="jobs-current" className="flex flex-col gap-3">
                <h2 id="jobs-current" className="font-display text-lg font-semibold">
                  Current
                </h2>
                {current.map(card)}
              </section>
            ) : null}

            {offers.length ? (
              <section aria-labelledby="jobs-offers" className="flex flex-col gap-3">
                <h2 id="jobs-offers" className="font-display text-lg font-semibold">
                  Offers
                </h2>
                {offers.map(card)}
              </section>
            ) : null}

            {past.length ? (
              <section aria-labelledby="jobs-past" className="flex flex-col gap-3">
                <h2 id="jobs-past" className="font-display scroll-mt-24 text-lg font-semibold">
                  Past jobs
                </h2>
                {pastList(false)}
              </section>
            ) : null}
          </>
        )}
      </FreshDriverAuthority>
    </JobsPage>
  );
}
