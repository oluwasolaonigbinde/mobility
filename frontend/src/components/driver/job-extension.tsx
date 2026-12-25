"use client";

import { useRef, useState, useTransition } from "react";
import { stopJobAction } from "@/app/driver/(portal)/assignments/actions";
import { Button } from "@/components/ui/button";
import { ConfirmationDialog } from "@/components/ui/confirmation-dialog";
import type { JobExtensionView } from "@/lib/driver/assignments";

/** On Home and the job card: the job's later end, and the earlier date it can still stop on. */
export function JobExtension({ view }: { view: JobExtensionView | null }) {
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | undefined>();
  const [confirming, setConfirming] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  if (!view) return null;
  const { jobId, message, stop } = view;

  return (
    <div className="border-edge mt-4 rounded-xl border p-4">
      <p className="text-sm leading-6">{message}</p>
      {stop ? (
        <>
          <Button
            ref={triggerRef}
            type="button"
            variant="ghost"
            disabled={pending}
            onClick={() => setConfirming(true)}
            className="mt-3 h-11 w-full"
          >
            {pending ? "Working…" : stop.label}
          </Button>
          <p className="text-muted mt-2 text-xs">{stop.until}</p>
          <ConfirmationDialog
            open={confirming}
            onOpenChange={setConfirming}
            title={`${stop.label}?`}
            description={stop.confirm}
            cancelLabel="Keep this job"
            confirmLabel={stop.label}
            onConfirm={() => {
              setConfirming(false);
              setError(undefined);
              startTransition(async () => {
                const result = await stopJobAction(jobId, stop.stopsAt);
                if (result.error) setError(result.error);
              });
            }}
            returnFocusRef={triggerRef}
            pending={pending}
          />
        </>
      ) : null}
      {error ? (
        <p role="alert" className="text-coral mt-2 text-xs">
          {error}
        </p>
      ) : null}
    </div>
  );
}
