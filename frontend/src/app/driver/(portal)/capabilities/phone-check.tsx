"use client";

import { useState } from "react";
import { BackLink } from "@/components/ui/back-link";
import { Button } from "@/components/ui/button";
import { Panel } from "@/components/ui/panel";
import { PHONE_CHECK_COPY, readinessRows } from "@/lib/pwa/readiness-rows";
import { useCapabilityProbes } from "./use-capability-probes";

/** Plain phone readiness results for the driver, and to send to Terrax Media. */
export function PhoneCheck() {
  const { snapshot, passiveReady, busy, checkAll } = useCapabilityProbes();
  const [checked, setChecked] = useState(false);
  const [copyNotice, setCopyNotice] = useState("");

  async function runCheck() {
    await checkAll();
    setChecked(true);
  }

  async function copyResult() {
    try {
      if (!navigator.clipboard) throw new Error("clipboard unavailable");
      const summary = readinessRows(snapshot).map((row) => {
        const known = checked || (row.passive && passiveReady);
        return `${row.label}: ${known ? (row.ok ? "Yes" : "No") : "Not checked yet"}`;
      });
      await navigator.clipboard.writeText(["Cardvert phone settings check", ...summary].join("\n"));
      setCopyNotice(PHONE_CHECK_COPY.copied);
    } catch {
      setCopyNotice(PHONE_CHECK_COPY.failed);
    }
  }

  // Only what is known shows, the problems first; the copied result still lists every row.
  const rows = readinessRows(snapshot)
    .filter((row) => checked || (row.passive && passiveReady))
    .sort((a, b) => Number(a.ok) - Number(b.ok));

  return (
    <div className="flex flex-col gap-4">
      <div>
        <BackLink href="/driver/help">Help</BackLink>
        <h1 className="font-display text-2xl font-semibold tracking-tight">Phone settings check</h1>
        <p className="text-muted mt-2 text-sm leading-6">
          Checks that this phone can record your trips. Location is only asked for when you press
          the button.
        </p>
      </div>

      <Button
        type="button"
        onClick={() => void runCheck()}
        disabled={!passiveReady || busy !== null}
        className="w-full"
      >
        {busy ? "Checking…" : checked ? "Check again" : "Check this phone"}
      </Button>

      {rows.length ? (
        <Panel className="overflow-hidden">
          <ul aria-label="Phone settings check results" className="divide-edge/60 divide-y">
            {rows.map((row) => (
              <li key={row.label} className="px-5 py-3.5">
                <div className="flex items-center justify-between gap-3 text-sm">
                  <p className="font-medium">{row.label}</p>
                  <p className={row.ok ? "text-green" : "text-coral"}>{row.ok ? "Yes" : "No"}</p>
                </div>
                {row.ok ? null : <p className="text-muted mt-1 text-sm">{row.fix}</p>}
              </li>
            ))}
          </ul>
        </Panel>
      ) : null}

      <div>
        <button
          type="button"
          className="text-green inline-flex min-h-11 items-center text-sm font-medium"
          onClick={() => void copyResult()}
        >
          {PHONE_CHECK_COPY.button}
        </button>
        <p role="status" aria-live="polite" className="text-muted text-sm">
          {copyNotice}
        </p>
      </div>
    </div>
  );
}
