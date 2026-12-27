import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Chip } from "@/components/staff/chips";
import { RecordHeader } from "@/components/staff/record-header";
import { Facts, Panel, QueuePosition } from "@/components/staff/review-layout";
import { Empty, Unavailable } from "@/components/staff/states";
import { adminValueFailure } from "@/lib/api/admin-read";
import { createApiClient } from "@/lib/api/client";
import { byInstallationView, installationViewLabel } from "@/lib/assignments/installation-views";
import { getSessionToken } from "@/lib/auth/session";
import { campaignClosed } from "@/lib/campaigns/cancellation";
import { shortDay, waitingFor } from "@/lib/staff/format";
import { complianceAccess } from "../../access";
import { decideInstallationAction } from "../../actions";
import { AutoReview, type AutoFile } from "../../auto-evidence";
import { queuePlace } from "../../queue";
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
  if (!job || !evidence) return <Unavailable what="these photos" retryHref={retry} />;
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
  const earlier = evidence.items.filter(
    (item) => item.id !== submission.id && item.status === "rejected",
  );
  const files: AutoFile[] = [
    ...byInstallationView(submission.photos).map((photo) => ({
      key: photo.stored_file_id,
      label: installationViewLabel(photo.view),
      fileId: photo.stored_file_id,
      kind: "installation" as const,
    })),
    ...(artwork?.stored_file_id
      ? [
          {
            key: `artwork-${artwork.id}`,
            label: "Approved artwork",
            fileId: artwork.stored_file_id,
            kind: "artwork" as const,
            reference: true,
          },
        ]
      : []),
  ];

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
        status={
          waiting && !closed ? (
            <>
              <Chip tone="gold">Installation</Chip>
              <span className="text-muted text-sm">
                {submission.revision > 1 ? `Version ${submission.revision} · ` : ""}Waiting{" "}
                {waitingFor(submission.submitted_at)?.toLowerCase()}
              </span>
            </>
          ) : undefined
        }
      />
      {!waiting || closed ? (
        <section className="staff-surface">
          <Empty>
            {closed
              ? `${closed} These photos need no decision.`
              : "Nothing to review for these photos."}{" "}
            <Link href={`/admin/campaigns/${job.campaign_id}?tab=cars`} className="staff-link">
              Open campaign
            </Link>
          </Empty>
        </section>
      ) : (
        <AutoReview
          title="Photos"
          size="large"
          files={files}
          facts={
            <>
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
                    job.new_design
                      ? {
                          label: "Photos sent for",
                          value: `${submission.creative_id === job.new_design.id ? "The new design" : "The old design"}${artwork ? `: ${artwork.name}` : ""}`,
                        }
                      : { label: "Design", value: artwork?.name },
                    { label: "Campaign starts", value: shortDay(job.campaign?.start_at) },
                  ]}
                />
              </Panel>
              {earlier.length ? (
                <Panel title="Earlier decisions">
                  <ol className="staff-history">
                    {earlier.map((item) => (
                      <li key={item.id}>
                        <span>
                          Changes asked{item.rejection_reason ? `: ${item.rejection_reason}` : ""}
                        </span>
                        <time dateTime={item.reviewed_at ?? item.submitted_at}>
                          {shortDay(item.reviewed_at ?? item.submitted_at)}
                        </time>
                      </li>
                    ))}
                  </ol>
                </Panel>
              ) : null}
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
