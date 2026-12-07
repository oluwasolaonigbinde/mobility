"use client";

import { useState, useSyncExternalStore } from "react";
import { useRouter } from "next/navigation";

/**
 * Re-run refusals the server gives a reason for, in staff words. Trying again gives the same
 * answer, so each says what is missing; any other refusal keeps the general message.
 */
export const RERUN_REFUSALS: Record<string, string> = {
  REPORT_NOT_DUE:
    "No report is due yet, or its daily figures aren't ready. Re-run works once the first weekly or final report is due and its figures are in.",
  REPORT_REQUEST_CONFLICT: "This request was already used for another report. Refresh the page.",
  CAMPAIGN_NOT_FOUND: "This campaign can't be found. Refresh the page.",
};

function subscribeToStorage(callback: () => void) {
  window.addEventListener("storage", callback);
  return () => window.removeEventListener("storage", callback);
}

export function RerunReportForm({ campaignId, staffId }: { campaignId: string; staffId: string }) {
  const router = useRouter();
  const [pendingId, setRequestId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const storageKey = `campaign-report-rerun:${staffId}:${campaignId}`;
  const previous = useSyncExternalStore(
    subscribeToStorage,
    () => {
      try {
        return sessionStorage.getItem(storageKey);
      } catch {
        return null;
      }
    },
    () => null,
  );
  const requestId = pendingId || previous;
  async function rerun() {
    const identity = requestId || crypto.randomUUID();
    setRequestId(identity);
    setBusy(true);
    try {
      sessionStorage.setItem(storageKey, identity);
    } catch {
      /* State retains it. */
    }
    try {
      const response = await fetch(`/api/admin/campaigns/${campaignId}/reports/re-run`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ client_request_id: identity }),
      });
      const body = (await response.json()) as { error?: { code?: string; message?: string } };
      if (!response.ok) {
        // A department refusal is final for this person; keep the request id as it was.
        if (body?.error?.code === "FORBIDDEN_DEPARTMENT" && body.error.message)
          throw new Error(body.error.message);
        if (response.status >= 400 && response.status < 500) {
          setRequestId(null);
          try {
            sessionStorage.removeItem(storageKey);
          } catch {
            /* optional */
          }
          // A refusal with a known reason is certain: nothing was requested, and it says why.
          const code = body?.error?.code;
          if (code && Object.hasOwn(RERUN_REFUSALS, code)) throw new Error(RERUN_REFUSALS[code]);
        }
        throw new Error("We couldn't confirm this request. Check the list before trying again.");
      }
      setRequestId(null);
      try {
        sessionStorage.removeItem(storageKey);
      } catch {
        /* optional */
      }
      setMessage("Report requested. Refresh the list when it is ready.");
      router.refresh();
    } catch (error) {
      setMessage(
        error instanceof Error
          ? error.message
          : "We couldn't confirm this. Check the list before trying again.",
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="mb-4 flex flex-wrap items-center justify-end gap-x-4 gap-y-2">
      <p role="status" className="text-muted text-sm">
        {message || (previous ? "Check the previous request before re-running again." : "")}
      </p>
      <button
        type="button"
        className="staff-btn staff-btn-secondary"
        disabled={busy}
        onClick={() => void rerun()}
      >
        {busy ? "Checking…" : requestId ? "Check request" : "Re-run"}
      </button>
    </div>
  );
}

export function ReportDownloads({ reportId, legacy }: { reportId: string; legacy: boolean }) {
  return (
    <div className="flex flex-wrap justify-end gap-4">
      {["csv", "pdf"].map((format) => (
        <a
          key={format}
          className="staff-link"
          aria-label={`Download ${format.toUpperCase()}`}
          href={`/api/admin/reports/${reportId}/download?format=${format}&legacy=${legacy}`}
        >
          {format.toUpperCase()}
        </a>
      ))}
    </div>
  );
}
