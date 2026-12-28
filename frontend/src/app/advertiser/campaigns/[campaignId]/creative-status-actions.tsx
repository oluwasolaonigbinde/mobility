"use client";

import { useActionState } from "react";
import { Button } from "@/components/ui/button";
import { Done } from "@/components/ui/done";
import { FilePicker } from "@/components/ui/file-picker";
import { ARTWORK_LIMITS, ARTWORK_TYPES, useCreativeUpload } from "@/lib/files/use-creative-upload";
import {
  replaceCreativeAndSubmitAction,
  submitCreativeForReviewAction,
  type CampaignReviewActionState,
} from "./actions";

/** Sends one artwork for review, as it is or with a new file. */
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
  const sent = replaceState.done ?? state.done;

  // Once it is sent the artwork is in review, and only the confirmation is left to show.
  if (status !== "draft" && status !== "rejected")
    return sent ? <Done className="mt-3">{sent}</Done> : null;

  return (
    <div className="mt-4 grid max-w-md gap-4">
      <form action={formAction} className="grid justify-items-start gap-2">
        <input type="hidden" name="campaign_id" value={campaignId} />
        <input type="hidden" name="creative_id" value={creativeId} />
        <Button
          type="submit"
          variant={replacement.stored ? "ghost" : "primary"}
          disabled={pending || replacing}
        >
          {pending
            ? "Sending…"
            : status === "rejected"
              ? "Send artwork again"
              : "Send artwork for review"}
        </Button>
        <Result state={state} />
      </form>
      <FilePicker
        label={`Replace this artwork (${ARTWORK_LIMITS})`}
        accept={ARTWORK_TYPES}
        state={replacement.state}
        error={replacement.error}
        onFile={(file) => void uploadReplacement(file)}
      />
      {replacement.stored ? (
        <form action={replaceAction} className="grid justify-items-start gap-2">
          <input type="hidden" name="campaign_id" value={campaignId} />
          <input type="hidden" name="creative_id" value={creativeId} />
          <input type="hidden" name="stored_file_id" value={replacement.stored.storedFileId} />
          <input type="hidden" name="creative_type" value={replacement.stored.creativeType} />
          <Button type="submit" disabled={replacing || pending}>
            {replacing ? "Sending…" : "Send new artwork"}
          </Button>
          <Result state={replaceState} />
        </form>
      ) : null}
    </div>
  );
}

function Result({ state }: { state: CampaignReviewActionState }) {
  if (state.error)
    return (
      <p role="alert" className="text-coral text-sm">
        {state.error}
      </p>
    );
  return state.done ? <Done>{state.done}</Done> : null;
}
