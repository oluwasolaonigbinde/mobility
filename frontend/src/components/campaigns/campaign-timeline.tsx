"use client";

import Link from "next/link";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { formatDateRange } from "@/lib/format";
import { campaignDay } from "@/lib/campaigns/day-progress";
import { statusLabel, type CampaignStatus } from "@/lib/campaigns/status";

type Campaign = {
  id: string;
  name: string;
  status: string;
  start_at: string | null;
  end_at: string | null;
};

const SHOWN = 5;
/** Under way first, then what starts next, then what ended last. */
const ORDER = ["active", "paused", "approved", "finished"];
const rank = (campaign: Campaign) => Math.max(1, ORDER.indexOf(campaign.status));

/** The company's dated campaigns, the nearest ones first. */
export function CampaignTimeline({ campaigns }: { campaigns: Campaign[] }) {
  const [all, setAll] = useState(false);
  const dated = campaigns
    .filter(({ start_at, end_at, status }) => start_at && end_at && ORDER.includes(status))
    .sort(
      (a, b) =>
        rank(a) - rank(b) ||
        (a.status === "finished"
          ? b.end_at!.localeCompare(a.end_at!)
          : a.start_at!.localeCompare(b.start_at!)),
    );
  // One campaign would only repeat the line in the list above.
  if (dated.length < 2) return null;
  return (
    <section
      className="border-edge bg-panel mt-6 rounded-2xl border p-5"
      aria-label="Campaign timeline"
    >
      <h2 className="font-display mb-4 text-lg font-semibold">Campaign timeline</h2>
      <ol className="grid gap-1">
        {(all ? dated : dated.slice(0, SHOWN)).map((campaign) => (
          <li
            key={campaign.id}
            className="border-green/30 hover:bg-raised/50 grid gap-x-4 gap-y-1 border-l-2 py-2 pl-4 sm:grid-cols-[1fr_auto]"
          >
            <Link
              href={`/advertiser/campaigns/${campaign.id}`}
              data-row-link
              className="hover:text-green min-w-0 text-sm font-semibold"
            >
              {campaign.name}
            </Link>
            <p className="text-muted text-sm sm:text-right">
              {formatDateRange(campaign.start_at, campaign.end_at)}
            </p>
            <p className="flex gap-4 text-sm sm:col-start-2 sm:justify-end">
              {campaign.status === "active" ? null : (
                <span className="text-muted">{statusLabel[campaign.status as CampaignStatus]}</span>
              )}
              <span className="text-green empty:hidden">
                {campaignDay(campaign.start_at, campaign.end_at, campaign.status)}
              </span>
            </p>
          </li>
        ))}
      </ol>
      {!all && dated.length > SHOWN ? (
        <Button variant="ghost" className="mt-3" onClick={() => setAll(true)}>
          Show more
        </Button>
      ) : null}
    </section>
  );
}
