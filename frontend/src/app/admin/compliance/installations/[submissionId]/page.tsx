import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { RecordHeader } from "@/components/staff/record-header";
import { RecordUnavailable } from "@/components/staff/record-unavailable";
import { Facts, Panel, QueuePosition } from "@/components/staff/review-layout";
import { Unavailable } from "@/components/staff/states";
import { adminValueFailure } from "@/lib/api/admin-read";
import { createApiClient } from "@/lib/api/client";
import { byInstallationView, installationViewLabel } from "@/lib/assignments/installation-views";
import { getSessionToken } from "@/lib/auth/session";
import { campaignClosed } from "@/lib/campaigns/cancellation";
import { receivedLine, shortDay } from "@/lib/staff/format";
import { complianceAccess } from "../../access";
import { decideInstallationAction } from "../../actions";
import { ArtworkImage, AutoReview, type AutoFile } from "../../auto-evidence";
import { queuePlace } from "../../queue";
import { ChangesAskedBefore, NothingToReview } from "../../review-closed";
import { backFallback } from "@/lib/staff/back-trail";

export const metadata: Metadata = { title: "Installation review" };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function InstallationReviewPage({
  params,
  searchParams,
}: {
  params: Promise<{ submissionId: string }>;
  searchParams: Promise<{ job?: string }>;
}) {
  const { access, refusal } = await complianceAccess();
  if (refusal) return refusal;
  const { submissionId } = await params;
  const { job: jobId } = await searchParams;
  if (!UUID.test(submissionId) || !jobId || !UUID.test(jobId)) notFound();
  const api = createApiClient(await getSessionToken());
  const [job, evidence, place] = await Promise.all([
    api
      .GET("/api/v1/admin/campaign-assignments/{assignment_id}", {
        params: { path: { assignment_id: jobId } },
      })
      .then(({ data }) => data)
      .catch(adminValueFailure),
    api
      .GET("/api/v1/admin/campaign-assignments/{assignment_id}/installation-evidence", {
        params: { path: { assignment_id: jobId } },
      })
      .then(({ data }) => data)
      .catch(adminValueFailure),
    queuePlace("installations", submissionId),
  ]);
  const retry = `/admin/compliance/installations/${submissionId}?job=${jobId}`;
  if (!job || !evidence)
    return (
      <RecordUnavailable
        back={backFallback("installations_review", access.departments)}
        title="Installation photos"
        what="these photos"
        retryHref={retry}
      />
    );
  const submission = evidence.items.find((item) => item.id === submissionId);
  if (!submission) notFound();
  const creatives = await api
    .GET("/api/v1/admin/campaigns/{campaign_id}/creatives", {
      params: { path: { campaign_id: job.campaign_id }, query: { limit: 100 } },
    })
    .then(({ data }) => data?.items)
    .catch(adminValueFailure);
  const artwork = creatives?.find((item) => item.id === submission.creative_id);
  const waiting = submission.status === "pending_review";
  const closed =
    campaignClosed(job.campaign?.status) ??
    (["accepted", "active"].includes(job.status) ? undefined : "This job is no longer open.");
  const driverName = job.driver_profile?.full_name ?? submission.driver_name ?? "Driver";
  const design = job.new_design
    ? submission.creative_id === job.new_design.id
      ? "New design"
      : "Old design"
    : undefined;
  const files: AutoFile[] = byInstallationView(submission.photos).map((photo) => ({
    key: photo.stored_file_id,
    label: installationViewLabel(photo.view),
    fileId: photo.stored_file_id,
    kind: "installation" as const,
  }));

  return (
    <>
      <RecordHeader
        back={backFallback("installations_review", access.departments)}
        aside={
          place.index && place.total ? (
            <QueuePosition
              index={place.index}
              total={place.total}
              previous={place.previous}
              next={place.next}
            />
          ) : undefined
        }
        title={driverName}
        titleHref={`/admin/drivers/${job.driver_profile_id}`}
        sub={
          waiting && !closed
            ? receivedLine("Installation photos", submission.submitted_at)
            : undefined
        }
      />
      {!waiting || closed ? (
        <NothingToReview
          reason={
            closed
              ? `${closed} These photos need no decision.`
              : "Nothing to review for these photos."
          }
          href={`/admin/campaigns/${job.campaign_id}?tab=cars`}
          label="Open campaign"
        />
      ) : (
        <AutoReview
          title="Photos"
          size="large"
          files={files}
          facts={
            <>
              {/* What every photo is compared with: first on a phone, in view beside them on a
                  laptop. */}
              {!creatives || artwork?.stored_file_id ? (
                <div className="max-xl:order-first">
                  <Panel title="Approved artwork">
                    {artwork?.stored_file_id ? (
                      <ArtworkImage fileId={artwork.stored_file_id} name="Approved artwork" />
                    ) : (
                      <Unavailable what="the approved artwork" retryHref={retry} />
                    )}
                  </Panel>
                </div>
              ) : null}
              <Panel title="Job">
                <Facts
                  stack
                  items={[
                    {
                      label: "Campaign",
                      value: (
                        <Link href={`/admin/campaigns/${job.campaign_id}`} className="staff-link">
                          {job.campaign?.name ?? submission.campaign_name}
                        </Link>
                      ),
                    },
                    { label: "Car", value: job.vehicle?.plate_number },
                    {
                      label: "Design",
                      value:
                        [design, creatives ? artwork?.name : "Unavailable"]
                          .filter(Boolean)
                          .join(": ") || undefined,
                    },
                    {
                      label: "Campaign starts",
                      value: shortDay(job.campaign?.start_at) ?? "No date yet",
                    },
                  ]}
                />
              </Panel>
              <ChangesAskedBefore
                retryHref={retry}
                items={evidence.items
                  .filter((item) => item.id !== submission.id && item.status === "rejected")
                  .map((item) => ({
                    id: item.id,
                    reason: item.rejection_reason,
                    at: item.reviewed_at ?? item.submitted_at,
                  }))}
              />
            </>
          }
          decide={
            access.can("installation.review")
              ? {
                  action: decideInstallationAction,
                  id: submission.id,
                  name: driverName,
                  approveTitle: "Approve these photos?",
                  sendLabel: "Send to driver",
                  next: place.after,
                }
              : undefined
          }
        />
      )}
    </>
  );
}
