"use client";

import { useActionState, useRef } from "react";
import { Button } from "@/components/ui/button";
import { Done } from "@/components/ui/done";
import { SelectField, TextareaField } from "@/components/ui/field";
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

function MessageField({ label, placeholder }: { label: string; placeholder: string }) {
  return (
    <TextareaField
      label={label}
      name="message"
      required
      maxLength={2000}
      placeholder={placeholder}
      className="min-h-28"
    />
  );
}

/** Raise a complaint: category, optional own record, message. */
export function RaiseComplaintForm({
  party,
  action,
  references,
}: {
  party: ComplaintParty;
  action: Action;
  references: ReferenceGroups | null;
}) {
  const [state, formAction, pending] = useIdempotentAction(action);
  const groups: Array<[string, "campaign" | "trip" | "payout", ReferenceOption[]]> = references
    ? [[party === "driver" ? "Jobs" : "Campaigns", "campaign", references.campaigns]]
    : [];

  return (
    <form action={formAction} className="flex flex-col gap-4">
      <SelectField label="What is it about?" name="category" required defaultValue="">
        <option value="" disabled>
          Choose one
        </option>
        {PARTY_CATEGORIES[party].map((category) => (
          <option key={category} value={category}>
            {CATEGORY_LABELS[category]}
          </option>
        ))}
      </SelectField>
      <div className="flex flex-col gap-1.5">
        <SelectField
          label={`Which ${party === "driver" ? "job" : "campaign"} is this about? (optional)`}
          name="reference"
        >
          <option value="">It’s about something else</option>
          {groups
            .filter(([, , options]) => options.length > 0)
            .map(([label, type, options]) => (
              <optgroup key={type} label={label}>
                {options.map((option) => (
                  <option key={option.id} value={`${type}:${option.id}`}>
                    {option.label}
                  </option>
                ))}
              </optgroup>
            ))}
        </SelectField>
        {references === null ? (
          <p className="text-muted text-xs">
            Your {party === "driver" ? "jobs" : "campaigns"} couldn&apos;t be loaded, so you
            can&apos;t pick one right now. You can still describe it in your message.
          </p>
        ) : null}
      </div>
      <MessageField
        label="Tell us what happened"
        placeholder="Say what went wrong and what you would like Terrax Media to do."
      />
      <Button type="submit" disabled={pending} className="self-start">
        {pending ? "Sending…" : "Send message"}
      </Button>
      <Feedback state={state} />
    </form>
  );
}

/** Add a message to an existing complaint (the driver or advertiser). */
export function ComplaintMessageForm({
  complaintId,
  action,
  label,
  placeholder,
  submitLabel,
}: {
  complaintId: string;
  action: Action;
  label: string;
  placeholder: string;
  submitLabel: string;
}) {
  // The form stays mounted when the new message arrives, so the confirmation
  // remains visible; React clears the fields after the action.
  const [state, formAction, pending] = useIdempotentAction(action);
  return (
    <form action={formAction} className="flex flex-col gap-3">
      <input type="hidden" name="complaint_id" value={complaintId} />
      <MessageField label={label} placeholder={placeholder} />
      <Button type="submit" disabled={pending} className="self-start">
        {pending ? "Sending…" : submitLabel}
      </Button>
      <Feedback state={state} />
    </form>
  );
}
