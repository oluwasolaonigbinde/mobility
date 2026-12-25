"use client";

import { useState } from "react";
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
        type="button"
        className="text-green underline disabled:opacity-60"
        disabled={pending}
        onClick={leave}
      >
        {pending ? "Saving…" : `I don’t drive for ${fleetName}`}
      </button>
      <p className="text-muted mt-1">
        Then you’re paid yourself, and we’ll ask for your bank details.
      </p>
      {error ? (
        <p role="alert" className="text-coral mt-2">
          {error}
        </p>
      ) : null}
    </div>
  );
}
