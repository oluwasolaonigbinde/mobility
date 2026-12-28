import Link from "next/link";
import type { ApiClient } from "@/lib/api/client";
import type { components } from "@/lib/api/schema";
import { loadAdvertiserPageData } from "@/lib/advertiser/page-data";
import { previewFile } from "@/lib/advertiser/campaign-visuals";
import { cx } from "@/lib/cx";
import { formatDate } from "@/lib/format";
import { CampaignArtwork } from "@/components/campaigns/campaign-artwork";
import { VanPreview } from "@/components/brand/van-preview";
import { PortalIcon } from "@/components/brand/portal-icon";
import { buttonClass } from "@/components/ui/button";
import { DataUnavailable } from "@/components/ui/data-unavailable";
import { StatusChip } from "@/components/ui/status-chip";
import { CreativeStatusActions } from "./creative-status-actions";
import { ArtworkWebsite } from "./artwork-website";
import { DesignChange } from "./design-change";

type Creative = components["schemas"]["CreativeRead"];
const labels: Record<string, string> = {
  approved: "Approved",
  pending_review: "In review",
  rejected: "Changes requested",
  draft: "Draft",
  archived: "Archived",
};

function ArtworkStatus({ status }: { status: string }) {
  return (
    <StatusChip
      tone={
        status === "approved"
          ? "green"
          : status === "rejected"
            ? "coral"
            : status === "archived"
              ? "default"
              : "amber"
      }
    >
      {labels[status] ?? "Waiting"}
    </StatusChip>
  );
}

export async function CampaignAssets({
  api,
  campaignId,
  campaignName,
  items: artwork,
  designs,
  invoices,
  canWrite,
  locked,
  changeAvailable,
  available,
  reasons,
}: {
  api: ApiClient;
  campaignId: string;
  campaignName: string;
  items: Creative[];
  /** The new designs asked for, newest first; undefined when they couldn't be loaded. */
  designs: components["schemas"]["DesignChangeList"] | undefined;
  invoices: components["schemas"]["InvoiceRead"][];
  canWrite: boolean;
  /** Production has started: a new design is asked for, priced and paid (Change the design). */
  locked: boolean;
  changeAvailable: boolean;
  available: boolean;
  reasons: Map<string, string | undefined>;
}) {
  const changes = designs?.items ?? [];
  const change = changes[0];
  const newDesigns = new Set(changes.map((item) => item.creative_id));
  const closed = new Set(
    changes.filter((item) => item.step === "closed").map((item) => item.creative_id),
  );
  const items = artwork.filter((item) => !closed.has(item.id));
  // A new design takes the old one's place in the picture once its printing has started.
  const notOnCars = new Set(
    changes.map((item) =>
      item.printing_started_at ? item.replaces_creative_id : item.creative_id,
    ),
  );
  const onCars = items.filter((item) => item.status === "approved" && !notOnCars.has(item.id));
  const current = onCars[0] ?? items.find((item) => item.status !== "archived");
  // The current artwork comes first and gets the large pictures.
  const artworks = await Promise.all(
    [...items]
      .filter((item) => item.status !== "archived")
      .sort((a, b) => Number(b.id === current?.id) - Number(a.id === current?.id))
      .map(async (item) => {
        // A new design keeps the QR code of the one it replaces.
        const isNew = newDesigns.has(item.id);
        const website = isNew
          ? null
          : await loadAdvertiserPageData(() =>
              api.GET(
                "/api/v1/advertiser/campaigns/{campaign_id}/creatives/{creative_id}/website",
                { params: { path: { campaign_id: campaignId, creative_id: item.id } } },
              ),
            );
        const fileId = item.asset_source === "managed_file" ? item.stored_file_id : null;
        const file = fileId
          ? await loadAdvertiserPageData(() =>
              api.GET("/api/v1/advertiser/files/{file_id}", {
                params: { path: { file_id: fileId } },
              }),
            )
          : null;
        return {
          item,
          isNew,
          website,
          file: file?.available && file.data.id === fileId ? file.data : null,
          openFile: item.scan_status === "clean" ? fileId : null,
        };
      }),
  );
  const page = `/advertiser/campaigns/${campaignId}`;
  const canReplace = canWrite && changeAvailable && !locked;
  return (
    <details className="brand-disclosure mb-6" open id="campaign-assets">
      <summary>Artwork and QR code</summary>
      <div className="disclosure-body">
        {!available ? (
          <p className="text-muted">
            Artwork couldn&apos;t be loaded.{" "}
            <a href={page} className="text-green font-semibold">
              Try again
            </a>
          </p>
        ) : (
          <>
            {artworks.length ? (
              <ul className="divide-edge grid gap-6 divide-y [&>li:not(:last-child)]:pb-6">
                {artworks.map(({ item, isNew, website, file, openFile }) => {
                  const large = item.id === current?.id;
                  const title =
                    item.mime_type === "application/pdf"
                      ? (file?.original_filename ?? item.name)
                      : item.name;
                  return (
                    <li key={item.id} className={large ? undefined : "sm:flex sm:gap-5"}>
                      <Pictures
                        item={item}
                        openFile={openFile}
                        campaignName={campaignName}
                        large={large}
                        canReplace={canReplace}
                      />
                      <div className={large ? "mt-4 min-w-0" : "mt-3 min-w-0 flex-1 sm:mt-0"}>
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                          <h3 className="min-w-0 font-semibold break-words">{title}</h3>
                          <ArtworkStatus status={item.status} />
                        </div>
                        {isNew && title.toLowerCase() !== "new design" ? (
                          <p className="mt-1 text-sm">New design</p>
                        ) : null}
                        {file ? (
                          <p className="text-muted mt-1 text-sm">
                            Uploaded {formatDate(file.created_at)}
                          </p>
                        ) : null}
                        {item.status === "rejected" ? (
                          <p className="text-coral mt-2 text-sm">
                            {reasons.get(item.id) ??
                              "The feedback couldn't be loaded. Refresh to try again."}
                          </p>
                        ) : null}
                        {canReplace ? (
                          <CreativeStatusActions
                            campaignId={campaignId}
                            creativeId={item.id}
                            status={item.status}
                          />
                        ) : null}
                        {!website ? null : website.available &&
                          website.data.creative_id === item.id ? (
                          <ArtworkWebsite
                            campaignId={campaignId}
                            creativeId={item.id}
                            destination={website.data.destination}
                            linked={Boolean(website.data.short_path)}
                            canWrite={canWrite}
                          />
                        ) : (
                          <p className="text-muted mt-4 text-sm">
                            Website link and QR code couldn&apos;t be loaded.{" "}
                            <a href={page} className="text-green font-semibold">
                              Try again
                            </a>
                          </p>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ul>
            ) : (
              <p className="text-muted text-sm">
                {canReplace ? "Upload your artwork to see it on the car." : "No artwork yet."}
              </p>
            )}
            {canReplace ? (
              <Link
                href={`/advertiser/campaigns/new?campaignId=${campaignId}&step=artwork`}
                className={buttonClass("ghost", artworks.length ? "mt-6" : "mt-4")}
              >
                {artworks.length ? "Add another artwork" : "Upload artwork"}
              </Link>
            ) : null}
            {canWrite && !changeAvailable ? (
              <p className="text-muted mt-4 text-sm">
                Artwork changes couldn&apos;t be checked.{" "}
                <a href={page} className="text-green font-semibold">
                  Refresh to try again
                </a>
                .
              </p>
            ) : null}
            {!locked ? null : designs ? (
              <DesignChange
                campaignId={campaignId}
                change={change}
                replaceable={items.filter((item) =>
                  designs.replaceable_creative_ids.includes(item.id),
                )}
                severalDesigns={onCars.length > 1}
                invoice={invoices.find((item) => change && item.design_change_id === change.id)}
                running={canWrite}
              />
            ) : (
              <DataUnavailable
                what="Your new design"
                reason="operational"
                retryHref={page}
                className="mt-5"
                plain
              />
            )}
          </>
        )}
      </div>
    </details>
  );
}

/** The artwork itself, and for the current one how it looks on a car. */
function Pictures({
  item,
  openFile,
  campaignName,
  large,
  canReplace,
}: {
  item: Creative;
  openFile: string | null;
  campaignName: string;
  large: boolean;
  /** Not printed yet, so how it fits is still to be checked. */
  canReplace: boolean;
}) {
  const file = previewFile([item]);
  const isPDF = item.mime_type === "application/pdf";
  const frame = "border-edge overflow-hidden rounded-xl border";
  const picture = file ? (
    <CampaignArtwork
      name={large ? campaignName : item.name}
      fileId={file}
      className={large ? "object-contain p-5" : "h-full w-full object-contain p-2"}
    />
  ) : (
    <div className="flex h-full flex-col items-center justify-center gap-2 p-3 text-center">
      <PortalIcon name="bill" className={large ? "text-green size-10" : "text-green size-6"} />
      {large && openFile ? (
        <OpenArtwork item={item} file={openFile} className={buttonClass("ghost")} />
      ) : null}
      {large && !openFile && !isPDF ? (
        <p className="text-muted text-sm">Your artwork preview is not available yet.</p>
      ) : null}
    </div>
  );
  if (!large)
    return (
      <div className="w-28 shrink-0">
        <div className={cx(frame, "h-20 bg-[#f5f0e5]")}>{picture}</div>
        {openFile && !file ? (
          <OpenArtwork
            item={item}
            file={openFile}
            className="text-green inline-flex min-h-11 items-center text-sm font-semibold"
          />
        ) : null}
      </div>
    );
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <div>
        <div className={cx(frame, "h-48 bg-[#f5f0e5] md:h-56")}>{picture}</div>
        {isPDF ? (
          <p className="text-muted mt-2 text-sm">A PDF can&apos;t be shown on the car.</p>
        ) : null}
      </div>
      {file ? (
        <div>
          <div className={cx(frame, "h-48 md:h-56")}>
            <VanPreview
              source={`/api/advertiser/artwork/${file}`}
              label="Preview of your artwork on a car"
            />
          </div>
          {canReplace ? (
            <p className="text-muted mt-2 text-sm">Terrax Media checks the fit before printing.</p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function OpenArtwork({
  item,
  file,
  className,
}: {
  item: Creative;
  file: string;
  className: string;
}) {
  return (
    <a
      href={`/api/advertiser/artwork/${file}`}
      target="_blank"
      rel="noopener noreferrer"
      className={className}
      aria-label={`Open artwork, ${item.name}`}
    >
      Open artwork
    </a>
  );
}
