import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Chip } from "@/components/staff/chips";
import { RecordHeader } from "@/components/staff/record-header";
import { Facts, Panel, QueuePosition } from "@/components/staff/review-layout";
import { Empty, Unavailable } from "@/components/staff/states";
import { adminValueFailure } from "@/lib/api/admin-read";
import { createApiClient } from "@/lib/api/client";
import { getSessionToken } from "@/lib/auth/session";
import { campaignClosed } from "@/lib/campaigns/cancellation";
import { shortDay, waitingFor } from "@/lib/staff/format";
import { complianceAccess } from "../../access";
import { decideArtworkAction } from "../../actions";
import { AutoReview } from "../../auto-evidence";
import { queuePlace } from "../../queue";
import { backFallback } from "@/lib/staff/back-trail";

export const metadata: Metadata = { title: "Artwork review" };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PLACEMENT: Record<string, string> = {
  vehicle_exterior: "Outside of the car",
  vehicle_interior: "Inside the car",
};

export default async function ArtworkReviewPage({
  params,
  searchParams,
}: {
  params: Promise<{ creativeId: string }>;
  searchParams: Promise<{ campaign?: string }>;
}) {
  const { access, refusal } = await complianceAccess();
  if (refusal) return refusal;
  const { creativeId } = await params;
  const { campaign: campaignId } = await searchParams;
  if (!UUID.test(creativeId) || !campaignId || !UUID.test(campaignId)) notFound();
  const api = createApiClient(await getSessionToken());
  const [creatives, campaign, history, designs, place] = await Promise.all([
    api
      .GET("/api/v1/admin/campaigns/{campaign_id}/creatives", {
        params: { path: { campaign_id: campaignId }, query: { limit: 100 } },
      })
      .then(({ data }) => data)
      .catch(adminValueFailure),
    api
      .GET("/api/v1/admin/campaigns/{campaign_id}", {
        params: { path: { campaign_id: campaignId } },
      })
      .then(({ data }) => data)
      .catch(adminValueFailure),
    api
      .GET("/api/v1/admin/creatives/{creative_id}/review-history", {
        params: { path: { creative_id: creativeId } },
      })
      .then(({ data }) => data)
      .catch(adminValueFailure),
    api
      .GET("/api/v1/admin/campaigns/{campaign_id}/design-changes", {
        params: { path: { campaign_id: campaignId } },
      })
      .then(({ data }) => data?.items)
      .catch(adminValueFailure),
    queuePlace("artwork", creativeId),
  ]);
  const retry = `/admin/compliance/artwork/${creativeId}?campaign=${campaignId}`;
  if (!creatives || !campaign || !designs)
    return <Unavailable what="this artwork" retryHref={retry} />;
  const creative = creatives.items.find((item) => item.id === creativeId);
  if (!creative) notFound();
  const newDesign = designs.find((change) => change.creative_id === creativeId);
  const waiting = creative.status === "pending_review";
  const closed = campaignClosed(campaign.status);
  const clean = creative.scan_status === "clean";
  const earlier = (history?.items ?? []).filter((event) => event.new_status === "rejected");

  return (
    <>
      <RecordHeader
        back={backFallback("artwork_review", access.departments)}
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
        title={creative.name}
        status={
          waiting && !closed ? (
            <>
              <Chip tone="gold">Artwork</Chip>
              <span className="text-muted text-sm">
                Waiting {waitingFor(creative.created_at)?.toLowerCase()}
              </span>
            </>
          ) : undefined
        }
      />
      {!waiting || closed ? (
        <section className="staff-surface">
          <Empty>
            {closed
              ? `${closed} This artwork needs no decision.`
              : "Nothing to review for this artwork."}{" "}
            <Link href={`/admin/campaigns/${campaignId}?tab=artwork`} className="staff-link">
              Open campaign
            </Link>
          </Empty>
        </section>
      ) : (
        <AutoReview
          title="Artwork"
          size="full"
          files={
            creative.stored_file_id
              ? [
                  {
                    key: creative.id,
                    label: creative.name,
                    fileId: creative.stored_file_id,
                    kind: "artwork",
                  },
                ]
              : []
          }
          facts={
            <>
              <Panel title="Details">
                <Facts
                  stack
                  items={[
                    {
                      label: "Campaign",
                      value: (
                        <Link href={`/admin/campaigns/${campaignId}`} className="staff-link">
                          {campaign.name}
                        </Link>
                      ),
                    },
                    { label: "Company", value: campaign.organization?.name },
                    ...(newDesign
                      ? [
                          { label: "For", value: "New design on a running campaign" },
                          {
                            label: "Replaces",
                            value: creatives.items.find(
                              (item) => item.id === newDesign.replaces_creative_id,
                            )?.name,
                          },
                        ]
                      : []),
                    { label: "Placement", value: PLACEMENT[creative.placement] },
                    ...(creative.width_px && creative.height_px
                      ? [
                          {
                            label: "Size",
                            value: (
                              <span className="staff-num">
                                {creative.width_px} × {creative.height_px} px
                              </span>
                            ),
                          },
                        ]
                      : []),
                  ]}
                />
              </Panel>
              {earlier.length ? (
                <Panel title="Earlier decisions">
                  <ol className="staff-history">
                    {earlier.map((event) => (
                      <li key={event.id}>
                        <span>
                          Changes asked
                          {event.rejection_reason ? `: ${event.rejection_reason}` : ""}
                        </span>
                        <time dateTime={event.created_at}>{shortDay(event.created_at)}</time>
                      </li>
                    ))}
                  </ol>
                </Panel>
              ) : null}
            </>
          }
          decide={
            access.can("artwork.review")
              ? {
                  action: decideArtworkAction,
                  id: creative.id,
                  name: creative.name,
                  approveTitle: "Approve this artwork?",
                  sendLabel: "Send to advertiser",
                  next: place.after,
                  blocked: clean ? undefined : "This file hasn't passed its safety check.",
                }
              : undefined
          }
        />
      )}
    </>
  );
}
