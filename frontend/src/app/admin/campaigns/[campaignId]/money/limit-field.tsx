"use client";

import { useState } from "react";
import { DialogField } from "@/components/staff/action-dialog";
import { formatMoney } from "@/lib/format";

/**
 * Approve funding's driver pay limit, filled with what is needed. A lower one is allowed, as
 * the money paid may not reach that figure, but the field says what it leaves out.
 */
export function LimitField({
  hint,
  suggested,
  needed,
  forChange,
}: {
  hint?: string;
  suggested: number;
  /** What the accepted and running jobs need in total, with the waiting change if any. */
  needed: number;
  /** A waiting change, not the jobs alone, sets that figure. */
  forChange: boolean;
}) {
  const [limit, setLimit] = useState(suggested ? suggested.toFixed(2) : "");
  const needs = `${forChange ? "Jobs and the waiting change" : "Jobs"} need ${formatMoney(needed, "NGN")}`;
  const low = limit.trim() !== "" && Number(limit) < needed;
  return (
    <>
      <DialogField label="Driver pay limit (₦)" hint={hint}>
        <input
          name="max_driver_liability"
          inputMode="decimal"
          required
          value={limit}
          onChange={(event) => setLimit(event.target.value)}
        />
      </DialogField>
      {needed ? (
        <p className="staff-note" role="status">
          {low
            ? `${needs}. With less, some can't start${forChange ? " or the change waits" : ""}.`
            : `${needs} in total.`}
        </p>
      ) : null}
    </>
  );
}
