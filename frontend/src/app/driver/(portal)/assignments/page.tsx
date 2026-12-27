import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { createApiClient } from "@/lib/api/client";
import { getSessionToken } from "@/lib/auth/session";
import { buttonClass } from "@/components/ui/button";
import { Panel } from "@/components/ui/panel";
import { StatusChip } from "@/components/ui/status-chip";
import { AssignmentActions } from "./assignment-actions";
import { InstallationEvidenceActions } from "./installation-evidence-actions";
import {
  assignmentStatusMeta as statusMeta,
  canLeaveJob,
  groupAssignments,
  jobCardState,
  jobDatesLine,
  jobExtension,
  jobPayLine,
  jobVisual,
  OFFER_EXTENSION_NOTE,
  pastJobDates,
  type DriverAssignment as Assignment,
  type DriverInstallationEvidence as Evidence,
  type InstallationEvidencePolicy as EvidencePolicy,
} from "@/lib/driver/assignments";
import { paidToText } from "@/lib/apply/application-rules";
import { readDriverApi } from "@/lib/driver/api-read";
import { DriverDataUnavailable } from "@/components/driver/data-unavailable";
import { FreshDriverAuthority } from "@/components/driver/fresh-authority";
import { fleetNote } from "@/lib/driver/profile-views";
import { JobExtension } from "@/components/driver/job-extension";
import { JobVisual } from "@/components/driver/job-visual";
import { PortalIcon } from "@/components/brand/portal-icon";

export const metadata: Metadata = { title: "Jobs" };

function JobTerms({ a }: { a: Assignment }) {
  return (
    <>
      <p className="mt-3 flex items-center gap-2 text-base font-semibold">
        <PortalIcon name="wallet" className="size-5 shrink-0" />
        {jobPayLine(a)}
      </p>
      {a.paid_to ? <p className="mt-1 text-sm">{paidToText(a.paid_to)}</p> : null}
    </>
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
  const { sentence, readyToDrive } = jobCardState({
    a,
    policy,
    evidence,
    activeId,
    photoStatus,
    tripsPaused,
    now,
  });
  return (
    <Panel className="p-5" id={`photos-${a.id}`}>
      <p className="mb-4 rounded-xl bg-[#f0f7ed] p-3 text-sm leading-6">{sentence}</p>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="text-base font-semibold">{a.campaign?.name ?? "Campaign"}</h3>
          <p className="text-muted mt-1 text-sm">{jobDatesLine(a)}</p>
          <p className="text-muted mt-0.5 text-sm">Car {a.vehicle?.plate_number ?? "—"}</p>
        </div>
        {/* Every card under Offers is an offer; the heading already says so. */}
        {a.status !== "offered" ? (
          <StatusChip tone={statusMeta[a.status].tone}>{statusMeta[a.status].label}</StatusChip>
        ) : null}
      </div>
      <JobTerms a={a} />
      <JobExtension view={jobExtension(a)} />
      {a.status === "offered" ? <p className="mt-3 text-sm">{OFFER_EXTENSION_NOTE}</p> : null}
      <JobVisual visual={jobVisual(a)} />
      <InstallationEvidenceActions
        a={{
          id: a.id,
          status: a.status,
          car_design: a.car_design,
          new_design: a.new_design,
        }}
        requiredViews={policy.required_views}
        latestEvidenceStatus={evidence?.status}
        rejectionReason={evidence?.rejection_reason ?? undefined}
        approvedUntil={evidence?.approved_until ?? undefined}
      />
      {readyToDrive ? (
        <Link href="/driver" className={buttonClass("primary", "mt-4 w-full")}>
          Go to the Home tab →
        </Link>
      ) : null}
      {canLeaveJob(a) ? (
        <details className="border-edge mt-4 border-t pt-3">
          <summary className="text-muted cursor-pointer text-sm">Job options</summary>
          <AssignmentActions
            assignmentId={a.id}
            campaignName={a.campaign?.name ?? "this job"}
            status={a.status}
          />
        </details>
      ) : ["active", "accepted", "finished"].includes(a.status) ? null : (
        <AssignmentActions
          assignmentId={a.id}
          campaignName={a.campaign?.name ?? "this job"}
          status={a.status}
          canAccept={Boolean(a.offer_terms && a.offer_terms_sha256)}
        />
      )}
    </Panel>
  );
}

function PastJob({ a }: { a: Assignment }) {
  const { ended, summary, detail } = pastJobDates(a);
  return (
    <li>
      <details className="border-edge bg-panel rounded-lg border">
        <summary className="flex cursor-pointer flex-wrap items-center justify-between gap-2 px-4 py-3">
          <span className="min-w-0">
            <span className="block text-sm font-medium">{a.campaign?.name ?? "Campaign"}</span>
            <span className="text-muted block text-xs">
              {summary} · Car {a.vehicle?.plate_number ?? "—"}
            </span>
          </span>
          {!ended ? (
            <StatusChip tone={statusMeta[a.status].tone}>{statusMeta[a.status].label}</StatusChip>
          ) : null}
        </summary>
        <div className="border-edge border-t px-4 pb-4">
          <p className="text-muted mt-1 text-sm">{detail}</p>
          <JobTerms a={a} />
        </div>
      </details>
    </li>
  );
}

export default async function DriverAssignmentsPage({
  searchParams,
}: {
  searchParams?: Promise<{ assignment_id?: string }>;
}) {
  const selectedAssignmentId = (await searchParams)?.assignment_id;
  const api = createApiClient(await getSessionToken());
  const assignments = await readDriverApi(() =>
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
  );

  if (assignments.state === "auth") redirect("/login");
  if (assignments.state !== "ready") {
    return (
      <div className="animate-rise flex flex-col gap-4">
        <h1 className="font-display text-2xl font-semibold tracking-tight">Jobs</h1>
        <DriverDataUnavailable
          title="Your jobs can't be shown"
          detail="Cardvert couldn't load your current or finished jobs. Try again shortly."
          retryHref="/driver/assignments"
        />
      </div>
    );
  }

  const items = assignments.data.items;
  const evidencePolicy = await readDriverApi(() =>
    api.GET("/api/v1/driver/installation-evidence/policy"),
  );
  if (evidencePolicy.state === "auth") redirect("/login");
  if (evidencePolicy.state !== "ready") {
    return (
      <div className="animate-rise flex flex-col gap-4">
        <h1 className="font-display text-2xl font-semibold tracking-tight">Jobs</h1>
        <DriverDataUnavailable
          title="Your jobs can't be shown"
          detail="Cardvert couldn't load your installation photos, so job actions are unavailable. Try again shortly."
          retryHref="/driver/assignments"
        />
      </div>
    );
  }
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
  if (evidenceHistories.some(([, history]) => history.state !== "ready")) {
    return (
      <div className="animate-rise flex flex-col gap-4">
        <h1 className="font-display text-2xl font-semibold tracking-tight">Jobs</h1>
        <DriverDataUnavailable
          title="Your jobs can't be shown"
          detail="Cardvert couldn't load your installation photo history, so job actions are unavailable. Try again shortly."
          retryHref="/driver/assignments"
        />
      </div>
    );
  }
  const active = await readDriverApi(() => api.GET("/api/v1/driver/campaign-assignments/active"));
  if (active.state === "auth") redirect("/login");
  if (active.state === "unavailable" && active.message) {
    return (
      <Panel className="p-5" role="alert">
        <p>{active.message}</p>
        <Link href="/driver/help" className="text-green mt-3 inline-block font-semibold">
          Contact support
        </Link>
      </Panel>
    );
  }
  if (
    active.state !== "ready" ||
    (active.data.assignment && active.data.photo_status === "unavailable")
  ) {
    return (
      <DriverDataUnavailable
        title="Photo status is unavailable"
        detail="Cardvert couldn't check your current photo task. Try again shortly."
        retryHref="/driver/assignments"
      />
    );
  }
  const evidenceByAssignment = new Map(
    evidenceHistories.map(([id, history]) => [
      id,
      history.state === "ready" ? history.data.items.at(-1) : undefined,
    ]),
  );
  // Only a note: the jobs stay readable when it can't be read.
  const profile = await readDriverApi(() => api.GET("/api/v1/driver/profile"));
  const note = profile.state === "ready" ? fleetNote(profile.data.work_blocks) : null;
  const { current, offers, past } = groupAssignments(items);
  const now = new Date().getTime();
  const card = (a: Assignment) => (
    <JobCard
      key={a.id}
      a={a}
      now={now}
      activeId={active.state === "ready" ? active.data.assignment?.id : undefined}
      photoStatus={active.state === "ready" ? active.data.photo_status : undefined}
      tripsPaused={active.state === "ready" && active.data.trips_paused}
      policy={evidencePolicy.data}
      evidence={evidenceByAssignment.get(a.id)}
    />
  );

  return (
    <FreshDriverAuthority
      refreshKey={crypto.randomUUID()}
      title="Reconnect to see your jobs"
      detail="Reconnect to check your current and finished jobs."
      retryHref="/driver/assignments"
    >
      <div className="animate-rise flex flex-col gap-6">
        <h1 className="font-display text-2xl font-semibold tracking-tight">Jobs</h1>

        {note ? (
          <Panel className="p-5">
            <p>{note}</p>
          </Panel>
        ) : null}

        {items.length === 0 ? (
          <Panel className="p-6 text-center">
            <p className="text-sm font-medium">No jobs yet</p>
            <p className="text-muted mt-1 text-sm">
              Job offers appear here once Terrax Media assigns your car.
            </p>
          </Panel>
        ) : null}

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
            <h2 id="jobs-past" className="font-display text-lg font-semibold">
              Past jobs
            </h2>
            <ul className="grid gap-2">
              {past.map((a) => (
                <PastJob key={a.id} a={a} />
              ))}
            </ul>
          </section>
        ) : null}
      </div>
    </FreshDriverAuthority>
  );
}
