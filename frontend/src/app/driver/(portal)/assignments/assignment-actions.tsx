"use client";

import { useRef, useState, useTransition } from "react";
import { assignmentAction } from "./actions";
import { Button } from "@/components/ui/button";
import { ConfirmationDialog } from "@/components/ui/confirmation-dialog";
import { FormMessage } from "@/components/ui/form-message";
import {
  assignmentNextStep,
  DECLINE_OFFER,
  OFFER_INCOMPLETE,
  type AssignmentAction,
  type AssignmentStep,
  type DriverAssignmentStatus as Status,
} from "@/lib/driver/assignments";

export function AssignmentActions({
  assignmentId,
  campaignName,
  status,
  canAccept = true,
}: {
  assignmentId: string;
  campaignName: string;
  status: Status;
  /** False when the offer lacks its full terms; the server would refuse it. */
  canAccept?: boolean;
}) {
  const [pending, startTransition] = useTransition();
  const [running, setRunning] = useState<AssignmentAction>();
  const [error, setError] = useState<string | undefined>();
  const [confirming, setConfirming] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const step = assignmentNextStep(status, canAccept);
  if (!step && status !== "offered") return null;

  function run(action: AssignmentAction) {
    setConfirming(false);
    setError(undefined);
    setRunning(action);
    startTransition(async () => {
      const result = await assignmentAction({ assignmentId, action });
      if (result.error) setError(result.error);
    });
  }
  /** Only the pressed button says what is happening; the other waits. */
  const label = ({ action, label, pendingLabel }: AssignmentStep) =>
    pending && running === action ? pendingLabel : label;

  return (
    <div className="mt-4 flex flex-col gap-2">
      {!step ? (
        <p className="text-sm leading-6">{OFFER_INCOMPLETE}</p>
      ) : step.action === "deactivate" ? (
        <button
          ref={triggerRef}
          type="button"
          disabled={pending}
          onClick={() => setConfirming(true)}
          className="text-coral min-h-11 self-start text-sm font-medium underline-offset-4 hover:underline disabled:opacity-50"
        >
          {label(step)}
        </button>
      ) : (
        <Button
          type="button"
          disabled={pending}
          onClick={() => run(step.action)}
          className="h-12 w-full"
        >
          {label(step)}
        </Button>
      )}
      {status === "offered" ? (
        <Button
          type="button"
          variant="ghost"
          disabled={pending}
          onClick={() => run("decline")}
          className="h-11 w-full"
        >
          {label(DECLINE_OFFER)}
        </Button>
      ) : null}
      <FormMessage>{error}</FormMessage>
      <ConfirmationDialog
        open={confirming}
        onOpenChange={setConfirming}
        title={`Stop ${campaignName}?`}
        description="You stop earning from this job and can't record trips for it. Ask Terrax Media if you want it back."
        cancelLabel="Keep this job"
        confirmLabel="Stop job"
        onConfirm={() => run("deactivate")}
        returnFocusRef={triggerRef}
        pending={pending}
      />
    </div>
  );
}
