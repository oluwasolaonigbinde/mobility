"use client";

import { useActionState, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Done } from "@/components/ui/done";
import { SelectField, TextareaField } from "@/components/ui/field";
import { Panel } from "@/components/ui/panel";
import type { ComplaintActionState } from "@/lib/complaints/actions";
import { CATEGORY_LABELS, PARTY_CATEGORIES, type ComplaintParty } from "@/lib/complaints/labels";

type Action = (state: ComplaintActionState, formData: FormData) => Promise<ComplaintActionState>;

export interface ReferenceOption {
  id: string;
  label: string;
}

export interface ReferenceGroups {
  campaigns: ReferenceOption[];
  trips: ReferenceOption[];
  payouts: ReferenceOption[];
}

const initial: ComplaintActionState = {};

/**
 * One idempotency key per message: kept across retries of the same send and
 * renewed only after a success. It is assigned at submit time rather than
 * rendered, so server and client HTML always match.
 */
function useIdempotentAction(action: Action) {
  const requestId = useRef<string | null>(null);
  return useActionState(async (previous: ComplaintActionState, formData: FormData) => {
    requestId.current ??= crypto.randomUUID();
    formData.set("client_request_id", requestId.current);
    const next = await action(previous, formData);
    if (next.done) requestId.current = null;
    return next;
  }, initial);
}

function Feedback({ state }: { state: ComplaintActionState }) {
  return (
    <div aria-live="polite">
      {state.error ? (
        <p role="alert" className="text-coral text-sm">
          {state.error}
        </p>
      ) : null}
      {state.done && !state.error ? <Done>{state.done}</Done> : null}
    </div>
  );
}

const MessageField = ({ label }: { label: string }) => (
  <TextareaField label={label} name="message" required maxLength={2000} className="min-h-28" />
);

/**
 * Help's title with "Send a message" beside it, and the form in place under it: opened by the
 * button, or from the start for someone who has sent nothing yet.
 */
export function HelpHeading({
  canSend,
  open: openAtFirst,
  ...form
}: {
  canSend: boolean;
  open: boolean;
} & Parameters<typeof RaiseComplaintForm>[0]) {
  const [pressed, setPressed] = useState(false);
  const open = canSend && (pressed || openAtFirst);
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1
          className={`font-display font-semibold tracking-tight ${form.party === "driver" ? "text-2xl" : "text-3xl"}`}
        >
          Help
        </h1>
        {canSend && !open ? <Button onClick={() => setPressed(true)}>Send a message</Button> : null}
      </div>
      {open ? (
        <Panel className="p-5">
          <h2 className="font-display mb-4 text-lg font-semibold">Send a message</h2>
          <RaiseComplaintForm {...form} autoFocus={pressed} />
        </Panel>
      ) : null}
    </>
  );
}

/** Raise a complaint: category, optional own record, message. */
export function RaiseComplaintForm({
  party,
  action,
  references,
  autoFocus = false,
}: {
  party: ComplaintParty;
  action: Action;
  /** Null when they couldn't be read. */
  references: ReferenceGroups | null;
  autoFocus?: boolean;
}) {
  const [state, formAction, pending] = useIdempotentAction(action);
  const thing = party === "driver" ? "job" : "campaign";

  return (
    <form action={formAction} className="flex flex-col gap-4">
      <SelectField
        label="What is it about?"
        name="category"
        required
        defaultValue=""
        autoFocus={autoFocus}
      >
        <option value="" disabled>
          Choose one
        </option>
        {PARTY_CATEGORIES[party].map((category) => (
          <option key={category} value={category}>
            {CATEGORY_LABELS[category]}
          </option>
        ))}
      </SelectField>
      {references === null ? (
        <p className="text-muted text-sm">
          Your {thing}s couldn&apos;t be loaded. Name the {thing} in your message.
        </p>
      ) : references.campaigns.length ? (
        <SelectField label={`Which ${thing} is this about? (optional)`} name="reference">
          <option value="">No particular {thing}</option>
          {references.campaigns.map((option) => (
            <option key={option.id} value={`campaign:${option.id}`}>
              {option.label}
            </option>
          ))}
        </SelectField>
      ) : null}
      <MessageField label="Tell us what happened" />
      <Button type="submit" disabled={pending} className="w-full sm:w-auto sm:self-start">
        {pending ? "Sending…" : "Send message"}
      </Button>
      <p className="text-muted text-sm">
        Terrax Media replies here and you&apos;ll get a notification.
      </p>
      <Feedback state={state} />
    </form>
  );
}

/** Add a message to an existing complaint (the driver or advertiser). */
export function ComplaintMessageForm({
  complaintId,
  action,
}: {
  complaintId: string;
  action: Action;
}) {
  // The form stays mounted when the new message arrives, so the confirmation
  // remains visible; React clears the fields after the action.
  const [state, formAction, pending] = useIdempotentAction(action);
  return (
    <form action={formAction} className="flex flex-col gap-3">
      <input type="hidden" name="complaint_id" value={complaintId} />
      <MessageField label="Your reply" />
      <Button type="submit" disabled={pending} className="w-full sm:w-auto sm:self-start">
        {pending ? "Sending…" : "Send message"}
      </Button>
      <Feedback state={state} />
    </form>
  );
}
