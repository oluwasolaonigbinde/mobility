import Link from "next/link";
import type { ApiClient } from "@/lib/api/client";
import type { components } from "@/lib/api/schema";
import { loadAdvertiserPageData } from "@/lib/advertiser/page-data";
import { previewFile } from "@/lib/advertiser/campaign-visuals";
import { formatDate } from "@/lib/format";
import { CampaignArtwork } from "@/components/campaigns/campaign-artwork";
import { VanPreview } from "@/components/brand/van-preview";
import { PortalIcon } from "@/components/brand/portal-icon";
import { DataUnavailable } from "@/components/ui/data-unavailable";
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
  const current =
    items.find((item) => item.status === "approved" && !notOnCars.has(item.id)) ??
    items.find((item) => item.status !== "archived");
  const file = previewFile(current ? [current] : []);
  const isPDF = current?.mime_type === "application/pdf";
  const metadataFile = current?.asset_source === "managed_file" ? current.stored_file_id : null;
  const openFile = current?.scan_status === "clean" ? metadataFile : null;
  const storedFile = metadataFile
    ? await loadAdvertiserPageData(() =>
        api.GET("/api/v1/advertiser/files/{file_id}", {
          params: { path: { file_id: metadataFile } },
        }),
      )
    : null;
  const fileDetails =
    storedFile?.available && storedFile.data.id === metadataFile ? storedFile.data : null;
  const websites = await Promise.all(
    items
      .filter((item) => item.status !== "archived")
      .map(async (item) => {
        // A new design keeps the QR code of the one it replaces.
        const result = newDesigns.has(item.id)
          ? null
          : await loadAdvertiserPageData(() =>
              api.GET(
                "/api/v1/advertiser/campaigns/{campaign_id}/creatives/{creative_id}/website",
                { params: { path: { campaign_id: campaignId, creative_id: item.id } } },
              ),
            );
        const metadataId = item.asset_source === "managed_file" ? item.stored_file_id : null;
        const itemFileId = item.scan_status === "clean" ? metadataId : null;
        const detail =
          item.id === current?.id
            ? storedFile
            : metadataId
              ? await loadAdvertiserPageData(() =>
                  api.GET("/api/v1/advertiser/files/{file_id}", {
                    params: { path: { file_id: metadataId } },
                  }),
                )
              : null;
        const uploadedFile =
          detail?.available && detail.data.id === metadataId ? detail.data : null;
        return { item, result, uploadedFile, itemFileId };
      }),
  );
  return (
    <details className="brand-disclosure mb-6" open id="campaign-assets">
      <summary>
        Campaign assets{" "}
        <span className="text-muted mr-5 ml-auto hidden text-sm font-normal sm:inline">
          Artwork and QR code
        </span>
      </summary>
      <div className="border-edge border-t p-5 md:p-6">
        {!available ? (
          <p className="text-muted">
            Artwork couldn&apos;t be loaded.{" "}
            <Link href={`/advertiser/campaigns/${campaignId}`} className="underline">
              Try again
            </Link>
          </p>
        ) : (
          <>
            <div className="grid gap-6 lg:grid-cols-2">
              <section>
                <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
                  <h2 className="font-semibold">Artwork</h2>
                  {canWrite && changeAvailable && !locked ? (
                    <a
                      href={`/advertiser/campaigns/new?campaignId=${campaignId}`}
                      className="text-green text-sm font-semibold"
                    >
                      {current ? "Replace artwork" : "Upload artwork"}
                    </a>
                  ) : null}
                </div>
                <div className="border-edge h-48 overflow-hidden rounded-xl border bg-[#f5f0e5]">
                  {current && !file ? (
                    <div className="flex h-full flex-col items-center justify-center gap-3 p-5 text-center">
                      <PortalIcon name="bill" className="text-green size-10" />
                      <p className="font-semibold">
                        {fileDetails?.original_filename ?? current.name}
                      </p>
                      {openFile ? (
                        <a
                          href={`/api/advertiser/artwork/${openFile}`}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="brand-secondary"
                        >
                          Open artwork
                        </a>
                      ) : (
                        <p className="text-muted text-sm">Artwork file</p>
                      )}
                    </div>
                  ) : (
                    <CampaignArtwork
                      name={campaignName}
                      fileId={file}
                      className="object-contain p-5"
                    />
                  )}
                </div>
                {current ? (
                  <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
                    <span
                      className={`rounded-full px-3 py-1 font-semibold ${current.status === "approved" ? "text-green bg-[#e3f4dd]" : current.status === "rejected" ? "text-coral bg-[#fde4e6]" : "bg-[#fdf3d3] text-[#7a5230]"}`}
                    >
                      {labels[current.status] ?? "Waiting"}
                    </span>
                    <span className="text-muted">
                      {fileDetails
                        ? `Uploaded ${formatDate(fileDetails.created_at)}`
                        : "Upload date unavailable"}
                    </span>
                  </div>
                ) : (
                  <p className="text-muted mt-3 text-sm">
                    Upload your artwork to see it on the car.
                  </p>
                )}
                {current?.status === "rejected" ? (
                  <p className="text-coral mt-3 text-sm">
                    {reasons.get(current.id) ??
                      "The feedback couldn't be loaded. Refresh to try again."}
                  </p>
                ) : null}
              </section>
              <section>
                <h2 className="mb-3 font-semibold">See it on a car</h2>
                <div className="border-edge h-48 overflow-hidden rounded-xl border">
                  <VanPreview
                    source={file ? `/api/advertiser/artwork/${file}` : null}
                    label="Preview of your artwork on a car"
                  />
                </div>
                <p className="text-muted mt-3 text-sm">
                  {isPDF
                    ? "Preview shows image files"
                    : current && !file
                      ? "Your artwork preview is not available yet."
                      : "A preview of the artwork. Terrax Media checks the fit before printing."}
                </p>
                {isPDF ? <p className="sr-only">PDF artwork</p> : null}
              </section>
            </div>
            {canWrite && !changeAvailable ? (
              <p className="text-muted mt-4 text-sm">
                Artwork changes couldn&apos;t be checked.{" "}
                <Link href={`/advertiser/campaigns/${campaignId}`} className="underline">
                  Refresh to try again
                </Link>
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
                invoice={invoices.find((item) => change && item.design_change_id === change.id)}
                running={canWrite}
              />
            ) : (
              <DataUnavailable
                title="Design changes unavailable"
                reason="operational"
                retryHref={`/advertiser/campaigns/${campaignId}`}
                className="mt-5"
              />
            )}
            {websites.map(({ item, result, uploadedFile, itemFileId }) => (
              <section key={item.id} className="border-edge mt-5 border-t pt-5">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="flex min-w-0 items-start gap-4">
                    <div className="border-edge h-20 w-28 shrink-0 overflow-hidden rounded-lg border bg-[#f5f0e5]">
                      {previewFile([item]) ? (
                        <CampaignArtwork
                          name={item.name}
                          fileId={previewFile([item])}
                          className="h-full w-full object-contain p-2"
                        />
                      ) : (
                        <div className="text-green flex h-full flex-col items-center justify-center gap-1 text-xs">
                          <PortalIcon name="bill" className="size-6" />
                          <span>
                            {item.mime_type === "application/pdf" ? "PDF artwork" : "Artwork file"}
                          </span>
                        </div>
                      )}
                    </div>
                    <div className="min-w-0">
                      <h3 className="font-semibold">
                        {item.mime_type === "application/pdf"
                          ? (uploadedFile?.original_filename ?? item.name)
                          : item.name}
                      </h3>
                      <p className="text-muted mt-1 text-sm">
                        <span
                          className={`inline-block rounded-full px-2 py-0.5 font-semibold ${item.status === "approved" ? "text-green bg-[#e3f4dd]" : item.status === "rejected" ? "text-coral bg-[#fde4e6]" : "bg-[#fdf3d3] text-[#7a5230]"}`}
                        >
                          {labels[item.status]}
                        </span>
                        {newDesigns.has(item.id) ? " · New design" : null}
                        {" · "}
                        {uploadedFile
                          ? `Uploaded ${formatDate(uploadedFile.created_at)}`
                          : "Upload date unavailable"}
                      </p>
                      {itemFileId && !previewFile([item]) ? (
                        <a
                          href={`/api/advertiser/artwork/${itemFileId}`}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-green mt-2 inline-block text-sm font-semibold"
                          aria-label={`Open ${item.name}`}
                        >
                          Open artwork
                        </a>
                      ) : null}
                      {item.status === "rejected" ? (
                        <p className="text-coral mt-2 text-sm">
                          {reasons.get(item.id) ??
                            "The feedback couldn't be loaded. Refresh to try again."}
                        </p>
                      ) : null}
                    </div>
                  </div>
                  {canWrite && changeAvailable && !locked ? (
                    <CreativeStatusActions
                      campaignId={campaignId}
                      creativeId={item.id}
                      status={item.status}
                    />
                  ) : null}
                </div>
                {!result ? (
                  <p className="text-muted mt-4 text-sm">Use the QR code you already have.</p>
                ) : result.available && result.data.creative_id === item.id ? (
                  <ArtworkWebsite
                    campaignId={campaignId}
                    creativeId={item.id}
                    destination={result.data.destination}
                    linked={Boolean(result.data.short_path)}
                    canWrite={canWrite}
                  />
                ) : (
                  <p className="text-muted mt-4 text-sm">
                    Website link and QR code couldn&apos;t be loaded.{" "}
                    <Link href={`/advertiser/campaigns/${campaignId}`} className="underline">
                      Try again
                    </Link>
                  </p>
                )}
              </section>
            ))}
          </>
        )}
      </div>
    </details>
  );
}
