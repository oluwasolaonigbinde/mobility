"use client";

import { useRef, useState } from "react";
import { ConfirmationDialog } from "@/components/ui/confirmation-dialog";
import { leaveFleetQuestion } from "@/lib/apply/application-rules";
import { onboardingResponseJson } from "@/lib/files/onboarding-upload";

/** Anyone can type an email with a fleet's code, so the person it reaches can say no. */
export function LeaveFleet({
  accessToken,
  fleetName,
  onLeft,
}: {
  accessToken: string;
  fleetName: string;
  onLeft: () => void;
}) {
  const button = useRef<HTMLButtonElement>(null);
  const [asking, setAsking] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();
  async function leave() {
    setPending(true);
    setError(undefined);
    try {
      await onboardingResponseJson(
        await fetch("/api/apply/onboarding/leave-fleet", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ application_access_token: accessToken }),
        }),
      );
      onLeft();
    } catch (caught) {
      setError((caught as Error).message);
      setPending(false);
    }
  }
  return (
    <div className="mt-3 text-sm">
      <button
        ref={button}
        type="button"
        className="text-green underline"
        onClick={() => {
          setError(undefined);
          setAsking(true);
        }}
      >
        I don’t drive for {fleetName}
      </button>
      <p className="text-muted mt-1">
        Then you’re paid yourself, and we’ll ask for your bank details.
      </p>
      <ConfirmationDialog
        {...leaveFleetQuestion(fleetName)}
        open={asking}
        onOpenChange={setAsking}
        onConfirm={leave}
        returnFocusRef={button}
        pending={pending}
        error={error}
        tone="primary"
      />
    </div>
  );
}
