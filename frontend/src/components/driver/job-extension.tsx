"use client";

import { useRef, useState, useTransition } from "react";
import { stopJobAction } from "@/app/driver/(portal)/assignments/actions";
import { Button } from "@/components/ui/button";
import { ConfirmationDialog } from "@/components/ui/confirmation-dialog";
import { FormMessage } from "@/components/ui/form-message";
import { cx } from "@/lib/cx";
import { JOB_ENDED, type JobExtensionView } from "@/lib/driver/assignments";

/** On Home and the job card: the job's later end, and the earlier date it can still stop on. */
export function JobExtension({
  view,
  className,
}: {
  view: JobExtensionView | null;
  className?: string;
}) {
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | undefined>();
  const [stopped, setStopped] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  // The answer stays on screen when the page it refreshed has nothing left to stop.
  if (!view && !error && !stopped) return null;
  const stop = view?.stop;

  return (
    <div className={cx("border-edge border-y py-4", className)}>
      {view ? (
        <p className="text-sm leading-6">{view.message}</p>
      ) : stopped ? (
        <p role="status" className="text-sm leading-6">
          {JOB_ENDED}
        </p>
      ) : null}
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
            {pending ? "Stopping…" : stop.button}
          </Button>
          <p className="text-muted mt-2 text-sm">{stop.until}</p>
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
                const result = await stopJobAction(view.jobId, stop.stopsAt);
                if (result.error) setError(result.error);
                else setStopped(stop.stopsAt === null);
              });
            }}
            returnFocusRef={triggerRef}
            pending={pending}
          />
        </>
      ) : null}
      <FormMessage className="mt-2">{error}</FormMessage>
    </div>
  );
}
