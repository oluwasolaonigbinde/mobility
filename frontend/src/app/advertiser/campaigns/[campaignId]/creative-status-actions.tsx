"use client";

import { useActionState } from "react";
import { Button } from "@/components/ui/button";
import { CREATIVE_UPLOAD_PHASE_LABELS } from "@/lib/files/creative-upload";
import { useCreativeUpload } from "@/lib/files/use-creative-upload";
import {
  replaceCreativeAndSubmitAction,
  submitCreativeForReviewAction,
  type CampaignReviewActionState,
} from "./actions";

export function CreativeStatusActions({
  campaignId,
  creativeId,
  status,
}: {
  campaignId: string;
  creativeId: string;
  status: string;
}) {
  const initialState: CampaignReviewActionState = {};
  const [state, formAction, pending] = useActionState(submitCreativeForReviewAction, initialState);
  const [replaceState, replaceAction, replacing] = useActionState(
    replaceCreativeAndSubmitAction,
    initialState,
  );
  const [replacement, uploadReplacement] = useCreativeUpload();

  if (status === "pending_review") {
    return <p className="micro text-amber text-right">Terrax Media is checking it</p>;
  }
  if (status !== "draft" && status !== "rejected") {
    return null;
  }

  return (
    <div className="flex max-w-72 flex-col items-end gap-2">
      <form action={formAction} className="flex flex-col items-end gap-1.5">
        <input type="hidden" name="campaign_id" value={campaignId} />
        <input type="hidden" name="creative_id" value={creativeId} />
        <Button type="submit" disabled={pending} className="h-8 px-3 text-xs">
          {pending
            ? "Submitting…"
            : status === "rejected"
              ? "Resubmit current artwork"
              : "Send artwork"}
        </Button>
        {state.error ? (
          <p role="alert" className="text-coral max-w-56 text-right text-xs">
            {state.error}
          </p>
        ) : null}
        {state.done && !state.error ? (
          <p className="text-green max-w-56 text-right text-xs">✓ {state.done}</p>
        ) : null}
      </form>
      <label className="micro text-muted text-right">
        {status === "rejected" ? "Upload this artwork again" : "Replace artwork"}
        <input
          type="file"
          accept="image/png,image/jpeg,image/webp,application/pdf"
          className="border-edge mt-1 block w-full rounded border p-1 text-xs"
          onChange={(event) => void uploadReplacement(event.currentTarget.files?.[0])}
        />
      </label>
      <p className="text-muted text-right text-xs">Add a PNG or JPG to see it on the car.</p>
      {replacement.phase ? (
        <p className="text-muted text-right text-xs" aria-live="polite">
          {replacement.phase === "clean"
            ? "✓ Replacement is ready"
            : CREATIVE_UPLOAD_PHASE_LABELS[replacement.phase]}
        </p>
      ) : null}
      {replacement.error ? (
        <p role="alert" className="text-coral text-right text-xs">
          {replacement.error}
        </p>
      ) : null}
      {replacement.stored ? (
        <form action={replaceAction} className="flex flex-col items-end gap-1.5">
          <input type="hidden" name="campaign_id" value={campaignId} />
          <input type="hidden" name="creative_id" value={creativeId} />
          <input type="hidden" name="stored_file_id" value={replacement.stored.storedFileId} />
          <input type="hidden" name="creative_type" value={replacement.stored.creativeType} />
          <Button type="submit" disabled={replacing} className="h-8 px-3 text-xs">
            {replacing ? "Replacing…" : "Replace and submit"}
          </Button>
          {replaceState.error ? (
            <p role="alert" className="text-coral max-w-56 text-right text-xs">
              {replaceState.error}
            </p>
          ) : null}
          {replaceState.done ? (
            <p className="text-green max-w-56 text-right text-xs">✓ {replaceState.done}</p>
          ) : null}
        </form>
      ) : null}
    </div>
  );
}
