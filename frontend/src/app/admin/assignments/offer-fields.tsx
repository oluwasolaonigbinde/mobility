"use client";

import { useEffect, useState } from "react";
import { DialogField, useConfirmWaits } from "@/components/staff/action-dialog";
import { campaignArtworkAction, type ArtworkChoice } from "./actions";

export interface Choice {
  id: string;
  label: string;
}

/**
 * The fields of a job offer. A choice already fixed by the page (the driver's only car,
 * the campaign being matched) is sent as it is; a single option is preselected.
 */
export function OfferFields({
  campaigns,
  campaignId,
  cars,
}: {
  /** Campaigns to choose from, when the page has no campaign of its own. */
  campaigns?: Choice[];
  campaignId?: string;
  cars?: Choice[];
}) {
  const [campaign, setCampaign] = useState(
    campaignId ?? (campaigns?.length === 1 ? campaigns[0]!.id : ""),
  );
  const [loaded, setLoaded] = useState<{
    campaign: string;
    items?: ArtworkChoice[];
    error?: string;
  }>();
  const artwork = loaded?.campaign === campaign ? loaded : undefined;
  useConfirmWaits(Boolean(campaign) && !artwork);

  useEffect(() => {
    let live = true;
    if (campaign)
      void campaignArtworkAction(campaign).then((result) => {
        if (live) setLoaded({ campaign, ...result });
      });
    return () => {
      live = false;
    };
  }, [campaign]);

  return (
    <>
      {campaignId ? (
        <input type="hidden" name="campaign_id" value={campaignId} />
      ) : (
        <DialogField label="Campaign">
          <select
            name="campaign_id"
            required
            value={campaign}
            onChange={(event) => setCampaign(event.target.value)}
          >
            <option value="">Choose a campaign</option>
            {campaigns?.map((item) => (
              <option key={item.id} value={item.id}>
                {item.label}
              </option>
            ))}
          </select>
        </DialogField>
      )}
      {cars ? (
        <DialogField label="Car">
          <select name="vehicle_id" required defaultValue={cars.length === 1 ? cars[0]!.id : ""}>
            {cars.length === 1 ? null : <option value="">Choose a car</option>}
            {cars.map((item) => (
              <option key={item.id} value={item.id}>
                {item.label}
              </option>
            ))}
          </select>
        </DialogField>
      ) : null}
      <DialogField label="Artwork">
        <select
          key={`${campaign}-${artwork ? "ready" : "loading"}`}
          name="creative_id"
          required
          disabled={!campaign || !artwork?.items?.length}
          defaultValue={artwork?.items?.length === 1 ? artwork.items[0]!.id : ""}
        >
          <option value="">
            {!campaign
              ? "Choose a campaign first"
              : !artwork
                ? "Loading…"
                : artwork.error
                  ? artwork.error
                  : artwork.items?.length
                    ? "Choose artwork"
                    : "No approved artwork"}
          </option>
          {artwork?.items?.map((item) => (
            <option key={item.id} value={item.id}>
              {item.name}
            </option>
          ))}
        </select>
      </DialogField>
      <DialogField label="Offer expires" hint="Nigeria time">
        <input type="datetime-local" name="expires_at" required />
      </DialogField>
    </>
  );
}
