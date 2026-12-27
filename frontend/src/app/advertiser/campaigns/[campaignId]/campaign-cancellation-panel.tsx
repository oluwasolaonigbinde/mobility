"use client";
import { useRef, useState, useTransition, type FormEvent } from "react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { TextareaField } from "@/components/ui/field";
import {
  requestCampaignCancellation,
  type CancellationRequestState,
} from "./cancellation-request-actions";

export function CampaignCancellationPanel({
  campaignId,
  pendingThreadId,
}: {
  campaignId: string;
  /** An open or answered cancellation request already sent for this campaign (REQ-194). */
  pendingThreadId?: string;
}) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [touched, setTouched] = useState(false);
  const [state, setState] = useState<CancellationRequestState>(
    pendingThreadId ? { threadId: pendingThreadId } : {},
  );
  // Sent from this panel, not found on load; the refreshed page then passes the same thread as pending.
  const [sent, setSent] = useState(false);
  const [pending, start] = useTransition();
  const request = useRef<string | null>(null);
  const sending = useRef(false);
  const reasonError = touched && !reason.trim() ? "Add a short reason." : undefined;
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setTouched(true);
    if (!reason.trim() || reason.trim().length > 2000 || sending.current) return;
    request.current ??= crypto.randomUUID();
    sending.current = true;
    start(async () => {
      try {
        const result = await requestCampaignCancellation(
          campaignId,
          reason.trim(),
          request.current!,
        );
        setSent(Boolean(result.threadId));
        setState(result);
      } catch {
        setState({
          error: "We couldn’t confirm your request. Try sending the same request again.",
        });
      } finally {
        sending.current = false;
      }
    });
  }
  if (state.threadId)
    return (
      <section aria-label="Cancellation request" className="basis-full" role="status">
        <p className="text-ink text-base">
          {sent ? "Request sent." : "Cancellation requested."} Your campaign continues until Terrax
          Media confirms.
        </p>
        <Link
          className="text-green mt-1 inline-flex min-h-11 items-center underline"
          href={`/advertiser/help/${state.threadId}`}
        >
          View cancellation request
        </Link>
      </section>
    );
  if (!open)
    return (
      <Button variant="ghost" onClick={() => setOpen(true)}>
        Ask to cancel this campaign
      </Button>
    );
  return (
    <section
      aria-label="Ask to cancel this campaign"
      className="border-edge mt-3 basis-full border-t pt-5"
    >
      <h2 className="font-display text-lg font-semibold">Ask to cancel this campaign</h2>
      <form onSubmit={submit}>
        <div className="mt-4">
          <TextareaField
            label="Reason"
            error={reasonError}
            value={reason}
            onChange={(event) => {
              setReason(event.target.value);
              request.current = null;
              setState({});
            }}
            onBlur={() => setTouched(true)}
            name="reason"
            required
            disabled={pending}
            minLength={1}
            maxLength={2000}
            className="min-h-24"
          />
        </div>
        {state.error ? (
          <p role="alert" className="text-coral mt-2 text-sm">
            {state.error}
          </p>
        ) : null}
        <p className="mt-4 text-sm">Your campaign continues until Terrax Media confirms.</p>
        <Button type="submit" variant="danger" disabled={pending} className="mt-3">
          {pending ? "Sending…" : "Ask Terrax Media to cancel"}
        </Button>
      </form>
    </section>
  );
}
