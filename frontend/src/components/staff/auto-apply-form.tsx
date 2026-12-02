"use client";

import type { ReactNode } from "react";

/** A GET filter form that applies each change as it is made. */
export function AutoApplyForm({ label, children }: { label: string; children: ReactNode }) {
  return (
    <form
      role="search"
      aria-label={label}
      className="staff-toolbar"
      onChange={(event) => event.currentTarget.requestSubmit()}
    >
      {children}
    </form>
  );
}
