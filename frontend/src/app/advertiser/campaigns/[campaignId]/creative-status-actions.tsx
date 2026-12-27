"use client";

import { useActionState } from "react";
import { Button } from "@/components/ui/button";
import { Done } from "@/components/ui/done";
import { FilePicker } from "@/components/ui/file-picker";
import { ARTWORK_TYPES, useCreativeUpload } from "@/lib/files/use-creative-upload";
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
        {state.done && !state.error ? <Done className="max-w-56">{state.done}</Done> : null}
      </form>
      <FilePicker
        label={status === "rejected" ? "Upload this artwork again" : "Replace artwork"}
        accept={ARTWORK_TYPES}
        state={replacement.state}
        error={replacement.error}
        onFile={(file) => void uploadReplacement(file)}
      />
      <p className="text-muted text-right text-xs">Add a PNG or JPG to see it on the car.</p>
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
          {replaceState.done ? <Done className="max-w-56">{replaceState.done}</Done> : null}
        </form>
      ) : null}
    </div>
  );
}
