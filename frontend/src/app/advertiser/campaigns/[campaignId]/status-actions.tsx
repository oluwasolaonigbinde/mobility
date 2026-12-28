"use client";

import Link from "next/link";
import { useActionState } from "react";
import { Button, buttonClass } from "@/components/ui/button";
import { Done } from "@/components/ui/done";
import { submitCampaignForReviewAction, type CampaignReviewActionState } from "./actions";

/** Sends a campaign that can still be edited for review, or opens its details or areas. */
export function StatusActions({
  campaignId,
  status,
  ready,
}: {
  campaignId: string;
  status: "draft" | "rejected";
  /** Nothing that review needs is missing. */
  ready: boolean;
}) {
  const initialState: CampaignReviewActionState = {};
  const [state, formAction, pending] = useActionState(submitCampaignForReviewAction, initialState);
  return (
    <form action={formAction} className="grid gap-3">
      <input type="hidden" name="campaign_id" value={campaignId} />
      <div className="flex flex-wrap gap-3">
        {ready ? (
          <Button type="submit" disabled={pending} className="w-full sm:w-auto">
            {pending
              ? "Submitting…"
              : status === "rejected"
                ? "Resubmit for review"
                : "Submit for review"}
          </Button>
        ) : null}
        <Link href={`/advertiser/campaigns/${campaignId}/edit`} className={buttonClass("ghost")}>
          Edit details
        </Link>
        <Link href={`/advertiser/campaigns/${campaignId}/map`} className={buttonClass("ghost")}>
          Edit areas
        </Link>
      </div>
      {state.error ? (
        <p role="alert" className="text-coral text-sm">
          {state.error}
        </p>
      ) : null}
      {state.done && !state.error ? <Done>{state.done}</Done> : null}
    </form>
  );
}
