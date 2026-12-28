"use client";

import { startTransition, useActionState } from "react";
import { Button } from "@/components/ui/button";
import { Done } from "@/components/ui/done";
import { TextareaField } from "@/components/ui/field";
import { FormMessage } from "@/components/ui/form-message";
import { DISPUTE_MAX_LENGTH } from "@/lib/driver/earnings-views";
import { submitFraudDisputeAction, type FraudDisputeActionState } from "./actions";

const initialState: FraudDisputeActionState = {};

export function DisputeForm({ flagId, tripId }: { flagId: string; tripId: string }) {
  const [state, formAction, pending] = useActionState(submitFraudDisputeAction, initialState);

  return (
    <form
      action={formAction}
      className="border-edge/60 mt-4 flex flex-col gap-3 border-t pt-4"
      onSubmit={(event) => {
        // Submitting by hand stops React emptying the form when the save is refused.
        // `action` stays so the form still posts, never a GET, before the script loads.
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        startTransition(() => formAction(data));
      }}
    >
      <input type="hidden" name="flag_id" value={flagId} />
      <input type="hidden" name="trip_id" value={tripId} />
      <TextareaField
        name="message"
        label="What happened on this trip?"
        hint="You can send one dispute for this trip. Terrax Media will reply here."
        required
        rows={4}
        maxLength={DISPUTE_MAX_LENGTH}
      />
      <Button type="submit" disabled={pending} className="w-full">
        {pending ? "Sending…" : "Send dispute"}
      </Button>
      <FormMessage>{state.error}</FormMessage>
      {state.done && !state.error ? <Done>{state.done}</Done> : null}
    </form>
  );
}
