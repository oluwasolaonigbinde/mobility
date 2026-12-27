"use client";

import { useState, useSyncExternalStore } from "react";
import { useRouter } from "next/navigation";

/**
 * Refusals the server gives a reason for, in staff words. Trying again gives the same
 * answer, so each says what is missing.
 */
export const RERUN_REFUSALS: Record<string, string> = {
  REPORT_NOT_DUE:
    "No report is due yet, or its daily figures aren't ready. Try again once the first weekly or final report is due and its figures are in.",
  REPORT_REQUEST_CONFLICT: "This request was already used for another report. Refresh the page.",
  CAMPAIGN_NOT_FOUND: "This campaign can't be found. Refresh the page.",
};

/** The request may have arrived: its number is kept, so checking never prepares a second one. */
const UNCERTAIN = "We couldn't confirm this request. Check the list before trying again.";

function subscribeToStorage(callback: () => void) {
  window.addEventListener("storage", callback);
  return () => window.removeEventListener("storage", callback);
}

export function RerunReportForm({
  campaignId,
  staffId,
  first = false,
}: {
  campaignId: string;
  staffId: string;
  /** No report is listed yet, though one is due. */
  first?: boolean;
}) {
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
  const clearRequest = () => {
    setRequestId(null);
    try {
      sessionStorage.removeItem(storageKey);
    } catch {
      /* optional */
    }
  };
  /** Sends the request and says what came of it. */
  async function send(identity: string): Promise<string> {
    let response: Response;
    let body: { error?: { code?: string; message?: string } } | null;
    try {
      response = await fetch(`/api/admin/campaigns/${campaignId}/reports/re-run`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ client_request_id: identity }),
      });
      body = await response.json();
    } catch {
      // No answer, or one that can't be read, decides nothing.
      return UNCERTAIN;
    }
    if (response.ok) {
      clearRequest();
      router.refresh();
      return "The report is being prepared.";
    }
    // A department refusal is final for this person; keep the request id as it was.
    if (body?.error?.code === "FORBIDDEN_DEPARTMENT" && body.error.message)
      return body.error.message;
    if (response.status < 400 || response.status >= 500) return UNCERTAIN;
    // A refusal is certain: nothing was requested.
    clearRequest();
    const code = body?.error?.code;
    return (
      (code && Object.hasOwn(RERUN_REFUSALS, code) ? RERUN_REFUSALS[code] : undefined) ??
      // The route has already put its own public words in place of the server's.
      (body?.error?.message?.trim() || undefined) ??
      "This report couldn't be requested. Try again."
    );
  }
  async function rerun() {
    const identity = requestId || crypto.randomUUID();
    setRequestId(identity);
    setBusy(true);
    try {
      sessionStorage.setItem(storageKey, identity);
    } catch {
      /* State retains it. */
    }
    setMessage(await send(identity));
    setBusy(false);
  }
  return (
    <div className="mb-4 flex flex-wrap items-center justify-end gap-x-4 gap-y-2">
      <p role="status" className="text-muted text-sm">
        {message ||
          (previous ? "Your last request may have gone through. Check the list first." : "")}
      </p>
      <button
        type="button"
        className="staff-btn staff-btn-secondary"
        disabled={busy}
        onClick={() => void rerun()}
      >
        {busy
          ? "Checking…"
          : requestId
            ? "Check request"
            : first
              ? "Prepare report"
              : "Prepare again"}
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
