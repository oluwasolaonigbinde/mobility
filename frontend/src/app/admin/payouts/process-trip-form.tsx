"use client";

import { PortalIcon } from "@/components/brand/portal-icon";

import { useActionState } from "react";
import { processTripAction, type ProcessTripState } from "./actions";
import { Button } from "@/components/ui/button";

const initialState: ProcessTripState = {};

export function ProcessTripForm({ tripId }: { tripId: string }) {
  const [state, formAction, pending] = useActionState(processTripAction, initialState);

  return (
    <form action={formAction} className="flex flex-col gap-3">
      <div className="flex gap-2">
        <input id="pt-trip" name="trip_id" type="hidden" value={tripId} required />
        <Button type="submit" disabled={pending} className="shrink-0">
          {pending ? "Recalculating…" : "Recalculate this trip"}
        </Button>
      </div>

      {state.error ? (
        <p
          role="alert"
          className="border-coral/40 bg-coral/10 text-coral rounded-lg border px-3.5 py-2.5 text-sm"
        >
          {state.error}
        </p>
      ) : null}
      {!state.error && state.steps?.length ? (
        <ol className="border-green/40 bg-green/10 flex flex-col gap-1.5 rounded-lg border px-3.5 py-2.5">
          {state.steps.map((s, i) => (
            <li key={i} className="text-green flex items-center gap-1.5 text-xs">
              <PortalIcon name="check" className="size-3.5 shrink-0" />
              {s}
            </li>
          ))}
        </ol>
      ) : null}
    </form>
  );
}
